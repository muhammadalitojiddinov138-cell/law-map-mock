"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const test = require("node:test");

const server = fs.readFileSync("server.js", "utf8");
const variant = JSON.parse(fs.readFileSync("data/open-test-variant-1.seed.json", "utf8"));
const variant2 = JSON.parse(fs.readFileSync("seeds/open-test-variant-2.seed.json", "utf8"));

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

test("variant 2 seed contains 35 MCQ and 10 open questions with separate IDs", () => {
  assert.equal(variant2.id, "national-certificate-2");
  assert.equal(variant2.enabled, false);
  assert.equal(variant2.questions.length, 45);
  assert.equal(variant2.questions.filter(q => q.type === "test").length, 35);
  assert.equal(variant2.questions.filter(q => q.type === "open").length, 10);
  assert.equal(new Set(variant2.questions.map(q => q.id)).size, 45);
  assert.ok(variant2.questions.every(q => q.id.startsWith("national-certificate-2-")));
  assert.ok(variant2.questions.slice(0, 35).every(q =>
    Number.isInteger(q.correctIndex) && q.correctIndex >= 0 && q.correctIndex < q.options.length
  ));
  assert.ok(variant2.questions.slice(35).every(q => q.expectedAnswer && Array.isArray(q.expectedAnswers)));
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

test("national certificate thresholds are applied on the 0-75 mock scale", () => {
  const source = extract("function nationalCertificateLevel", "function validOpenCertificateSerial");
  const helpers = loadFunctions(source, ["nationalCertificateLevel", "openTestAttemptSummary"], {
    isOpenAnswerCorrect: (_question, answer) => answer === "yes",
    estimateOpenTestRasch: () => 0
  });
  assert.equal(helpers.nationalCertificateLevel(70), "A");
  assert.equal(helpers.nationalCertificateLevel(70.01), "A+");
  assert.equal(helpers.nationalCertificateLevel(65), "A");
  assert.equal(helpers.nationalCertificateLevel(60), "B+");
  assert.equal(helpers.nationalCertificateLevel(55), "B");
  assert.equal(helpers.nationalCertificateLevel(50), "C+");
  assert.equal(helpers.nationalCertificateLevel(46), "C");
  assert.equal(helpers.nationalCertificateLevel(45.99), "Порог не достигнут");

  const questions = [
    ...Array.from({ length: 35 }, (_, i) => ({
      id: "t" + i, type: "test", correctIndex: 0, difficulty: 0
    })),
    ...Array.from({ length: 10 }, (_, i) => ({
      id: "o" + i, type: "open", expectedAnswer: "yes", maxPoints: 1
    }))
  ];
  const answers = {};
  questions.slice(0, 32).forEach(q => { answers[q.id] = "0"; });
  questions.slice(35).forEach(q => { answers[q.id] = "yes"; });
  const result = helpers.openTestAttemptSummary({ questions }, { answers });
  assert.equal(result.totalCorrect, 42);
  assert.equal(result.score75, 70);
  assert.equal(result.grade, "A");
  assert.match(result.scoreMethod, /не официальное Rasch-шкалирование/);
  answers.t32 = "0";
  const next = helpers.openTestAttemptSummary({ questions }, { answers });
  assert.equal(next.totalCorrect, 43);
  assert.equal(next.grade, "A+");
});

test("live variant migration updates only expert difficulty metadata", () => {
  assert.match(server, /Migrate only item difficulty metadata from the reviewed seed/);
  assert.match(server, /Preserve live question text, answer keys, publication state and participant attempts/);
  const migration = extract("function openTestVariants()", "function openTestParticipants()");
  assert.doesNotMatch(migration, /liveQuestion\.correctIndex\s*=/);
});
