"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const test = require("node:test");

const server = fs.readFileSync("server.js", "utf8");
const variant = JSON.parse(fs.readFileSync("data/open-test-variant-1.seed.json", "utf8"));

function extract(start, end) {
  const from = server.indexOf(start);
  const to = server.indexOf(end, from);
  assert.notEqual(from, -1, `Missing source function: ${start}`);
  assert.notEqual(to, -1, `Missing source boundary: ${end}`);
  return server.slice(from, to);
}

function loadFunctions(source, names, extra = {}) {
  const context = { ...extra };
  vm.createContext(context);
  vm.runInContext(source + "\n" + names.map(name => `globalThis.${name} = ${name};`).join("\n"), context);
  return context;
}

const answerHelpers = loadFunctions(
  extract("function normalizeOpenAnswer", "function estimateOpenTestRasch"),
  ["normalizeOpenAnswer", "isOpenAnswerCorrect"]
);
const validationHelpers = loadFunctions(
  extract("function validateOpenTestAnswers", 'app.put("/api/open-tests/:variantId/answers"'),
  ["validateOpenTestAnswers"]
);

test("variant 1 contains exactly 35 MCQ and 10 open questions", () => {
  assert.equal(variant.id, "national-certificate-1");
  assert.equal(variant.questions.length, 45);
  assert.equal(variant.questions.filter(q => q.type === "test").length, 35);
  assert.equal(variant.questions.filter(q => q.type === "open").length, 10);
  assert.equal(new Set(variant.questions.map(q => q.id)).size, 45);
});

test("Q11 original wording and provisional calibration disclosure are preserved", () => {
  const q11 = variant.questions.find(q => q.id.endsWith("q11"));
  assert.match(q11.text, /номер статьи не указан в исходном тексте/);
  assert.equal(variant.scoring.officialStatus, "provisional");
  assert.match(variant.scoring.difficultySource, /not empirically calibrated/i);
  assert.ok(variant.questions.filter(q => q.type === "test").every(q => q.difficultyCalibrated === false));
});

test("open answer normalization accepts equivalent punctuation, case and ё/е", () => {
  assert.equal(answerHelpers.normalizeOpenAnswer("  «ЗадержАние»! "), "задержание");
  assert.equal(answerHelpers.normalizeOpenAnswer("Ёлка"), "елка");
  assert.equal(answerHelpers.isOpenAnswerCorrect({
    expectedAnswer: "ЗАДЕРЖАНИЕ",
    expectedAnswers: ["арест"]
  }, "задержание"), true);
  assert.equal(answerHelpers.isOpenAnswerCorrect({
    expectedAnswer: "ЗАДЕРЖАНИЕ",
    expectedAnswers: ["арест"]
  }, "арест"), true);
  assert.equal(answerHelpers.isOpenAnswerCorrect({ expectedAnswer: "ЗАДЕРЖАНИЕ" }, ""), false);
});

test("answer validation accepts partial autosaves and rejects malformed payloads", () => {
  const sample = { questions: [
    { id: "mcq", type: "test", options: ["A", "B", "C", "D"] },
    { id: "open", type: "open" }
  ] };
  assert.deepEqual(
    JSON.parse(JSON.stringify(validationHelpers.validateOpenTestAnswers(sample, { mcq: "2" }))),
    { answers: { mcq: "2" } }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(validationHelpers.validateOpenTestAnswers(sample, { open: "Ответ" }))),
    { answers: { open: "Ответ" } }
  );
  assert.match(validationHelpers.validateOpenTestAnswers(sample, { unknown: "1" }).error, /неизвестный вопрос/i);
  assert.match(validationHelpers.validateOpenTestAnswers(sample, { mcq: "9" }).error, /некорректный вариант/i);
  assert.match(validationHelpers.validateOpenTestAnswers(sample, { open: "x".repeat(20001) }).error, /слишком длинный/i);
  assert.ok(validationHelpers.validateOpenTestAnswers(sample, []).error);
});

test("analysis access closes exactly 72 hours after completion", () => {
  assert.match(server, /const OPEN_TEST_ANALYSIS_HOURS = 72;/);
  assert.match(server, /completedAt\.getTime\(\) \+ OPEN_TEST_ANALYSIS_HOURS \* 3600000/);
  const source = extract("function analysisIsOpen", 'app.post("/api/open-tests/:variantId/start"');
  let now = Date.parse("2026-12-01T12:00:00.000Z");
  class FixedDate extends Date { static now() { return now; } }
  const helpers = loadFunctions(source, ["analysisIsOpen"], { Date: FixedDate });
  const attempt = {
    status: "completed",
    completedAt: "2026-12-01T12:00:00.000Z",
    analysisExpiresAt: "2026-12-04T12:00:00.000Z"
  };
  assert.equal(helpers.analysisIsOpen(attempt), true);
  now += 72 * 60 * 60 * 1000;
  assert.equal(helpers.analysisIsOpen(attempt), false);
  assert.equal(helpers.analysisIsOpen({ ...attempt, analysisExpiresAt: "not-a-date" }), false);
});

test("certificate access is not coupled to the 72-hour result window", () => {
  const downloadRoute = server.slice(
    server.indexOf('app.get("/api/open-tests/certificate/:serial"'),
    server.indexOf('app.get("/api/open-tests/certificate/verify/:serial"')
  );
  assert.ok(downloadRoute.length > 0, "certificate download route must exist");
  assert.match(downloadRoute, /certificateSerial/);
  assert.doesNotMatch(downloadRoute, /analysisIsOpen|analysisExpiresAt/);
  assert.match(server, /app\.get\("\/api\/open-tests\/certificate\/verify\/:serial"/);
});

test("attempts are isolated by variant ID and completed attempts cannot be restarted", () => {
  assert.match(server, /user\.attempts\[variant\.id\]/);
  assert.match(server, /attempt\?\.status === "completed"/);
  assert.match(server, /if \(!variant\.enabled && !attempt\)/);
});
