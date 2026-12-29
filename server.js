
"use strict";

const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const dns = require("dns");

// Prefer IPv4 on hosts where outbound IPv6 routes are unavailable.
if (typeof dns.setDefaultResultOrder === "function") {
  dns.setDefaultResultOrder("ipv4first");
}
const multer = require("multer");
const pdfParse = require("pdf-parse");
const PDFDocument = require("pdfkit");
const QRCode = require("qrcode");

const app = express();
const PORT = process.env.PORT || 3000;

const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const CERT_DIR = path.join(DATA_DIR, "certificates");

const FILES = {
  questions: path.join(DATA_DIR, "questions.json"),
  results: path.join(DATA_DIR, "results.json"),
  participants: path.join(DATA_DIR, "participants.json")
};

const OPEN_TEST_FILES = {
  variants: path.join(DATA_DIR, "open_test_variants.json"),
  participants: path.join(DATA_DIR, "open_test_participants.json"),
  invites: path.join(DATA_DIR, "open_test_invites.json")
};

const OPEN_TEST_CHANNEL = process.env.OPEN_TEST_CHANNEL_USERNAME || "@law_basicss";
const OPEN_TEST_ANALYSIS_HOURS = 72;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(CERT_DIR, { recursive: true });

app.use(express.json({ limit: "5mb" }));
app.use(express.static(PUBLIC_DIR));

let bot = null;
let latestPreview = null;
function describeTelegramError(error) {
  const details = {
    name: error?.name || "Error",
    message: error?.message || String(error),
    code: error?.code || null,
    cause: error?.cause?.message || null,
    errors: Array.isArray(error?.errors)
      ? error.errors.map(item => ({
          name: item?.name || "Error",
          message: item?.message || String(item),
          code: item?.code || null,
          syscall: item?.syscall || null,
          address: item?.address || null,
          port: item?.port || null
        }))
      : []
  };

  return JSON.stringify(details);
}

const telegramDiagnostics = {
  pollingStarted: false,
  pollingError: null,
  lastChatMemberUpdateAt: null,
  lastChatMemberUpdate: null,
  lastJoinRequestUpdateAt: null,
  lastJoinRequestUpdate: null
};

const CONFIG = {
  title: "LAW MAP",
  totalQuestions: 45,
  testQuestions: 35,
  openQuestions: 10,
  durationMinutes: Number(process.env.DURATION_MINUTES || 90),
  registrationStart:
    process.env.REGISTRATION_START || "2026-12-16T17:00:00+05:00",
  registrationDeadline:
    process.env.REGISTRATION_DEADLINE || "2026-12-16T19:00:00+05:00",
  examStart:
    process.env.EXAM_START || "2026-12-16T20:00:00+05:00"
};

const BOT_TOKEN = process.env.BOT_TOKEN || "";
const WEBAPP_URL = process.env.WEBAPP_URL || "";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const ADMIN_SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || "";

const COOKIE_NAME = "lawmap_admin_session";
const SESSION_DURATION = 8 * 60 * 60 * 1000;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const isPdf =
      file.mimetype === "application/pdf" ||
      file.originalname.toLowerCase().endsWith(".pdf");

    cb(isPdf ? null : new Error("Разрешены только PDF-файлы."), isPdf);
  }
});

// ==================================================
// JSON STORAGE
// ==================================================

function ensureFile(file, value = []) {
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
  }
}

Object.values(FILES).forEach(file => ensureFile(file));
Object.values(OPEN_TEST_FILES).forEach(file => ensureFile(file));

function readJson(file, fallback = []) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed;
  } catch (error) {
    console.error("JSON read error:", file, error.message);
    return fallback;
  }
}

function backupFile(file) {
  if (!fs.existsSync(file)) return;

  const backup = `${file}.${Date.now()}.bak`;
  fs.copyFileSync(file, backup);
}

function writeJson(file, data) {
  const temp = `${file}.tmp`;

  fs.writeFileSync(
    temp,
    JSON.stringify(data, null, 2),
    "utf8"
  );

  fs.renameSync(temp, file);
}

function updateJson(file, data) {
  backupFile(file);
  writeJson(file, data);
}

function participants() {
  const data = readJson(FILES.participants, []);
  return Array.isArray(data) ? data : [];
}

function results() {
  const data = readJson(FILES.results, []);
  return Array.isArray(data) ? data : [];
}

function questions() {
  const data = readJson(FILES.questions, []);
  return Array.isArray(data) ? data : [];
}

function findParticipant(userId) {
  return participants().find(
    p => String(p.telegramId) === String(userId)
  );
}

function findParticipantById(id) {
  return participants().find(
    p => String(p.id) === String(id)
  );
}

function updateParticipant(updated) {
  const list = participants();
  const index = list.findIndex(p => p.id === updated.id);

  if (index < 0) {
    throw new Error("Участник не найден.");
  }

  list[index] = updated;
  updateJson(FILES.participants, list);

  return updated;
}

function saveAllParticipants(list) {
  updateJson(FILES.participants, list);
}

function syncResult(participant, existingList = null) {
  const list = existingList || results();

  let record = list.find(
    r => String(r.participantId) === String(participant.id)
  );

  if (!record) {
    record = {
      participantId: participant.id,
      telegramId: participant.telegramId,
      name: participant.name
    };

    list.push(record);
  }

  Object.assign(record, {
    participantId: participant.id,
    telegramId: participant.telegramId,
    name: participant.name,
    answers: participant.answers || {},
    examQuestionIds: participant.examQuestionIds || [],
    status: participant.status,
    completedAt: participant.completedAt || null,
    certificateSerial: participant.certificateSerial || null,
    openScores: participant.openScores || {},
    published: Boolean(participant.published),
    finalScore: participant.published
      ? participant.finalScore
      : null,
    grade: participant.published
      ? participant.grade
      : null,
    publishedAt: participant.publishedAt || null
  });

  if (!existingList) {
    updateJson(FILES.results, list);
  }

  return record;
}

// ==================================================
// GENERAL HELPERS
// ==================================================

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));

  return x.length === y.length &&
    crypto.timingSafeEqual(x, y);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function validSerial(serial) {
  return /^[A-Za-z0-9-]{3,80}$/.test(String(serial || ""));
}

function gradeForScore(score) {
  if (score >= 90) return "A+";
  if (score >= 80) return "A";
  if (score >= 70) return "B+";
  if (score >= 60) return "B";
  if (score >= 50) return "C+";
  if (score >= 40) return "C";
  return "Не пройдено";
}

// ==================================================
// ADMIN AUTHENTICATION
// ==================================================

function sign(value) {
  return crypto
    .createHmac("sha256", ADMIN_SESSION_SECRET)
    .update(value)
    .digest("base64url");
}

function createSession() {
  const payload = Buffer.from(JSON.stringify({
    role: "admin",
    expires: Date.now() + SESSION_DURATION
  })).toString("base64url");

  return `${payload}.${sign(payload)}`;
}

function verifySession(token) {
  if (!token || !ADMIN_SESSION_SECRET) return false;

  const parts = token.split(".");
  if (parts.length !== 2) return false;

  if (!safeEqual(parts[1], sign(parts[0]))) return false;

  try {
    const data = JSON.parse(
      Buffer.from(parts[0], "base64url").toString("utf8")
    );

    return data.role === "admin" && data.expires > Date.now();
  } catch {
    return false;
  }
}

function getCookie(req, name) {
  const cookies = (req.headers.cookie || "").split(";");

  for (const item of cookies) {
    const index = item.indexOf("=");

    if (index < 0) continue;

    if (item.slice(0, index).trim() === name) {
      return decodeURIComponent(item.slice(index + 1).trim());
    }
  }

  return "";
}

function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === "production";

  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Strict; Max-Age=28800${secure ? "; Secure" : ""}`
  );
}

function clearSessionCookie(res) {
  const secure = process.env.NODE_ENV === "production";

  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`
  );
}

function requireAdmin(req, res, next) {
  if (!verifySession(getCookie(req, COOKIE_NAME))) {
    return res.status(401).json({
      error: "Требуется вход администратора."
    });
  }

  next();
}

// ==================================================
// TELEGRAM AUTHENTICATION
// ==================================================

function verifyTelegramInitData(initData) {
  if (!BOT_TOKEN || !initData) return null;

  try {
    const params = new URLSearchParams(initData);
    const hash = params.get("hash");

    if (!hash) return null;

    params.delete("hash");

    const authDate = Number(params.get("auth_date"));

    if (
      !authDate ||
      Math.abs(Date.now() / 1000 - authDate) > 86400
    ) {
      return null;
    }

    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");

    const secret = crypto
      .createHmac("sha256", "WebAppData")
      .update(BOT_TOKEN)
      .digest();

    const calculated = crypto
      .createHmac("sha256", secret)
      .update(dataCheckString)
      .digest("hex");

    if (!safeEqual(hash, calculated)) return null;

    const user = JSON.parse(params.get("user") || "{}");

    return user.id ? user : null;
  } catch {
    return null;
  }
}

function requireParticipant(req, res, next) {
  const user = verifyTelegramInitData(
    req.headers["x-telegram-init-data"]
  );

  if (!user) {
    return res.status(401).json({
      error: "Не удалось подтвердить Telegram-профиль. Откройте приложение через бота."
    });
  }

  req.telegramUser = user;
  next();
}

// ==================================================
// SCHEDULE
// ==================================================

function getSchedule() {
  const now = Date.now();

  const registrationStart =
    new Date(CONFIG.registrationStart).getTime();

  const registrationDeadline =
    new Date(CONFIG.registrationDeadline).getTime();

  const examStart =
    new Date(CONFIG.examStart).getTime();

  const examEnd =
    examStart + CONFIG.durationMinutes * 60000;

  let status = "before_registration";

  if (now >= registrationStart && now < registrationDeadline) {
    status = "registration";
  } else if (now >= registrationDeadline && now < examStart) {
    status = "waiting";
  } else if (now >= examStart && now < examEnd) {
    status = "running";
  } else if (now >= examEnd) {
    status = "finished";
  }

  return {
    status,
    registrationStart: CONFIG.registrationStart,
    registrationDeadline: CONFIG.registrationDeadline,
    examStart: CONFIG.examStart,
    examEnd: new Date(examEnd).toISOString(),
    durationMinutes: CONFIG.durationMinutes,
    serverTime: new Date(now).toISOString()
  };
}

// ==================================================
// QUESTION HELPERS
// ==================================================

function publicQuestion(q) {
  return {
    id: q.id,
    type: q.type,
    text: q.text,
    options: q.type === "test" ? q.options : undefined
  };
}

function shuffle(array) {
  const result = [...array];

  for (let i = result.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }

  return result;
}

function createExamForParticipant(participant) {
  if (participant.examQuestionIds?.length) {
    participant.answers = participant.answers || {};
    return;
  }

  const all = questions();

  const tests = shuffle(
    all.filter(q => q.type === "test")
  );

  const opens = shuffle(
    all.filter(q => q.type === "open")
  );

  if (
    tests.length < CONFIG.testQuestions ||
    opens.length < CONFIG.openQuestions
  ) {
    throw new Error(
      `В базе недостаточно заданий. Нужно ${CONFIG.testQuestions} тестовых и ${CONFIG.openQuestions} открытых.`
    );
  }

  participant.examQuestionIds = [
    ...tests.slice(0, CONFIG.testQuestions),
    ...opens.slice(0, CONFIG.openQuestions)
  ].map(q => q.id);

  participant.answers = participant.answers || {};
  participant.openScores = participant.openScores || {};
  participant.examStartedAt = new Date().toISOString();
}

// ==================================================
// RASCH SCORING
// ==================================================

function logistic(value) {
  if (value > 30) return 1;
  if (value < -30) return 0;

  return 1 / (1 + Math.exp(-value));
}

function calculateRaschPreview(completedParticipants) {
  const bank = questions();
  const testQuestions = bank.filter(q => q.type === "test");

  if (testQuestions.length < CONFIG.testQuestions) {
    throw new Error("В базе недостаточно тестовых вопросов.");
  }

  if (!completedParticipants.length) {
    throw new Error("Нет завершённых попыток для расчёта.");
  }

  const itemDifficulties = {};

  // Difficulty estimates with Jeffreys Beta(0.5, 0.5) smoothing.
  for (const question of testQuestions) {
    let correct = 0;
    let total = 0;

    for (const participant of completedParticipants) {
      const assigned = participant.examQuestionIds || [];

      if (!assigned.includes(question.id)) continue;

      total++;

      const answer = participant.answers?.[question.id];

      if (String(answer) === String(question.correctIndex)) {
        correct++;
      }
    }

    const p = (correct + 0.5) / (total + 1);
    const safeP = clamp(p, 0.05, 0.95);

    itemDifficulties[question.id] = {
      difficulty: clamp(
        Math.log((1 - safeP) / safeP),
        -2.5,
        2.5
      ),
      correct,
      total
    };
  }

  const previews = [];

  for (const participant of completedParticipants) {
    const assignedTests = (participant.examQuestionIds || [])
      .map(id => bank.find(q => q.id === id))
      .filter(q => q && q.type === "test");

    if (assignedTests.length !== CONFIG.testQuestions) {
      throw new Error(
        `У участника ${participant.name} обнаружено ${assignedTests.length} тестовых вопросов вместо ${CONFIG.testQuestions}.`
      );
    }

    let theta = 0;
    let bestLogPosterior = -Infinity;

    // MAP ability estimate with N(0,1) prior.
    for (
      let candidate = -4;
      candidate <= 4.0001;
      candidate += 0.02
    ) {
      let logPosterior = -(candidate * candidate) / 2;

      for (const q of assignedTests) {
        const answer = participant.answers?.[q.id];

        const isCorrect =
          String(answer) === String(q.correctIndex);

        const difficulty =
          itemDifficulties[q.id]?.difficulty || 0;

        const probability = clamp(
          logistic(candidate - difficulty),
          0.000001,
          0.999999
        );

        logPosterior += isCorrect
          ? Math.log(probability)
          : Math.log(1 - probability);
      }

      if (logPosterior > bestLogPosterior) {
        bestLogPosterior = logPosterior;
        theta = candidate;
      }
    }

    let expectedCorrect = 0;

    for (const q of assignedTests) {
      const difficulty =
        itemDifficulties[q.id]?.difficulty || 0;

      expectedCorrect += logistic(theta - difficulty);
    }

    const testScore =
      (expectedCorrect / assignedTests.length) * 90;

    const assignedOpen = (participant.examQuestionIds || [])
      .map(id => bank.find(q => q.id === id))
      .filter(q => q && q.type === "open");

    if (assignedOpen.length !== CONFIG.openQuestions) {
      throw new Error(
        `У участника ${participant.name} обнаружено ${assignedOpen.length} открытых вопросов вместо ${CONFIG.openQuestions}.`
      );
    }

    let rawOpenTotal = 0;

    for (const q of assignedOpen) {
      const rawScore = Number(participant.openScores?.[q.id]);
      const maxPoints = Number(q.maxPoints || 1);

      rawOpenTotal += clamp(rawScore / maxPoints, 0, 1);
    }

    const openScore =
      (rawOpenTotal / assignedOpen.length) * 10;

    const totalScore = clamp(
      testScore + openScore,
      0,
      100
    );

    const score = Number(totalScore.toFixed(2));

    previews.push({
      participantId: participant.id,
      name: participant.name,
      testScore: Number(testScore.toFixed(2)),
      openScore: Number(openScore.toFixed(2)),
      score,
      totalScore: score,
      grade: gradeForScore(score),
      theta: Number(theta.toFixed(2))
    });
  }

  return {
    method: "Provisional regularized Rasch MAP",
    note:
      "Предварительная модель Rasch с регуляризацией. Из-за небольшого числа завершённых попыток результаты не являются полноценной стандартизированной калибровкой.",
    attempts: completedParticipants.length,
    itemDifficulties,
    results: previews,
    previews
  };
}

// ==================================================
// OPEN ANSWER REVIEW VALIDATION
// ==================================================

function getAssignedOpenQuestions(participant) {
  const bank = questions();

  return (participant.examQuestionIds || [])
    .map(id => bank.find(q => q.id === id))
    .filter(q => q && q.type === "open");
}

function findMissingOpenScores(participant) {
  const openQuestions = getAssignedOpenQuestions(participant);
  const scores = participant.openScores || {};

  return openQuestions.filter(q =>
    !Object.prototype.hasOwnProperty.call(scores, q.id)
  );
}

function validateAllOpenAnswers(completed) {
  for (const participant of completed) {
    const openQuestions = getAssignedOpenQuestions(participant);

    if (openQuestions.length !== CONFIG.openQuestions) {
      throw new Error(
        `У участника ${participant.name} некорректное количество открытых вопросов.`
      );
    }

    const missing = findMissingOpenScores(participant);

    if (missing.length) {
      throw new Error(
        `Не проверены все открытые ответы участника: ${participant.name}. Осталось: ${missing.length}.`
      );
    }
  }
}

// ==================================================
// CERTIFICATE GENERATION
// ==================================================

function findCertificateFont() {
  const candidates = [
    path.join(__dirname, "node_modules", "dejavu-fonts-ttf", "ttf", "DejaVuSans.ttf"),
    path.join(__dirname, "fonts", "DejaVuSans.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf"
  ];

  return candidates.find(file => fs.existsSync(file)) || null;
}

async function generateCertificate(participant) {
  if (
    !participant.published ||
    participant.finalScore === null ||
    participant.finalScore === undefined
  ) {
    throw new Error("Результаты ещё не опубликованы.");
  }

  if (!participant.certificateSerial) {
    participant.certificateSerial =
      `LMM-2026-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  }

  const serial = participant.certificateSerial;

  if (!validSerial(serial)) {
    throw new Error("Некорректный номер сертификата.");
  }

  const file = path.join(CERT_DIR, `${serial}.pdf`);

  const verifyUrl =
    `${WEBAPP_URL.replace(/\/$/, "")}/api/certificate/verify/${serial}`;

  const qr = await QRCode.toDataURL(verifyUrl);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      layout: "landscape",
      margins: {
        top: 55,
        bottom: 55,
        left: 65,
        right: 65
      }
    });

    const stream = fs.createWriteStream(file);

    stream.on("finish", () => resolve(file));
    stream.on("error", reject);

    doc.on("error", reject);
    doc.pipe(stream);

    const width = doc.page.width;
    const height = doc.page.height;

    const font = findCertificateFont();

    if (font) {
      doc.font(font);
    }

    doc.rect(22, 22, width - 44, height - 44)
      .lineWidth(3)
      .stroke("#C49B51");

    doc.rect(31, 31, width - 62, height - 62)
      .lineWidth(0.8)
      .stroke("#C49B51");

    doc.fillColor("#101B33")
      .fontSize(30)
      .text("LAW MAP", 0, 75, {
        align: "center"
      });

    doc.fillColor("#C49B51")
      .fontSize(34)
      .text("CERTIFICATE", 0, 125, {
        align: "center"
      });

    doc.fillColor("#555555")
      .fontSize(13)
      .text("OF COMPLETION", 0, 165, {
        align: "center"
      });

    doc.fillColor("#222222")
      .fontSize(14)
      .text("This certificate is presented to", 0, 205, {
        align: "center"
      });

    doc.fillColor("#101B33")
      .fontSize(25)
      .text(participant.name || "Participant", 65, 240, {
        width: width - 130,
        align: "center"
      });

    doc.fillColor("#444444")
      .fontSize(13)
      .text(
        "for completing the LAW MAP examination.",
        65,
        285,
        {
          width: width - 130,
          align: "center"
        }
      );

    doc.fillColor("#101B33")
      .fontSize(18)
      .text(
        `FINAL SCORE: ${Number(participant.finalScore).toFixed(2)} / 100`,
        0,
        330,
        { align: "center" }
      );

    doc.fontSize(15)
      .text(`CATEGORY: ${participant.grade}`, 0, 360, {
        align: "center"
      });

    doc.fontSize(10)
      .text(`Certificate ID: ${serial}`, 65, 420);

    doc.text(
      `Date: ${new Date().toLocaleDateString("en-GB", {
        timeZone: "Asia/Tashkent"
      })}`,
      65,
      438
    );

    doc.image(qr, width - 145, 400, {
      width: 75,
      height: 75
    });

    doc.fontSize(8)
      .fillColor("#777777")
      .text("Scan QR code to verify", width - 190, 480, {
        width: 165,
        align: "center"
      });

    doc.end();
  });
}

// ==================================================
// PUBLIC GENERAL API
// ==================================================

app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    project: CONFIG.title
  });
});

// ==================================================
// OPEN TESTING — isolated data and invitation access
// ==================================================

function openTestVariants() {
  const data = readJson(OPEN_TEST_FILES.variants, []);
  const seedFiles = [
    path.join(__dirname, "seeds", "open-test-variant-1.seed.json"),
    path.join(__dirname, "seeds", "open-test-variant-2.seed.json")
  ];
  const seeds = [];
  for (const seedPath of seedFiles) {
    if (!fs.existsSync(seedPath)) continue;
    try {
      const seed = JSON.parse(fs.readFileSync(seedPath, "utf8"));
      if (seed && typeof seed.id === "string" && Array.isArray(seed.questions)) seeds.push(seed);
    } catch (error) {
      console.error("Не удалось прочитать seed открытого тестирования:", seedPath, error.message);
    }
  }

  const variants = Array.isArray(data) ? data : [];
  let changed = false;

  // Add new seed variants without replacing live variants, attempts or publication settings.
  for (const seed of seeds) {
    if (variants.some(v => v.id === seed.id)) continue;
    if (seed.questions.length !== 45 ||
        seed.questions.filter(q => q.type === "test").length !== 35 ||
        seed.questions.filter(q => q.type === "open").length !== 10) continue;
    variants.push(seed);
    changed = true;
  }

  // Migrate only item difficulty metadata from the reviewed seed for matching questions in variant 1.
  // Preserve live question text, answer keys, publication state and participant attempts.
  const firstSeed = seeds.find(v => v.id === "national-certificate-1");
  const liveVariant = firstSeed && variants.find(v => v.id === firstSeed.id);
  if (liveVariant && Array.isArray(liveVariant.questions)) {
    for (const liveQuestion of liveVariant.questions) {
      if (liveQuestion.type !== "test") continue;
      const seedQuestion = firstSeed.questions.find(q => q.id === liveQuestion.id && q.type === "test");
      if (!seedQuestion || !Number.isFinite(Number(seedQuestion.difficulty))) continue;
      if (
        Number(liveQuestion.difficulty) !== Number(seedQuestion.difficulty) ||
        liveQuestion.difficultyMethod !== seedQuestion.difficultyMethod ||
        liveQuestion.difficultyCalibrated !== false
      ) {
        liveQuestion.difficulty = Number(seedQuestion.difficulty);
        liveQuestion.difficultyMethod = seedQuestion.difficultyMethod || "expert_precalibration_v2";
        liveQuestion.difficultyCalibrated = false;
        changed = true;
      }
    }
  }

  if (changed) updateJson(OPEN_TEST_FILES.variants, variants);
  return variants;
}

function openTestParticipants() {
  const data = readJson(OPEN_TEST_FILES.participants, []);
  return Array.isArray(data) ? data : [];
}

function openTestInvites() {
  const data = readJson(OPEN_TEST_FILES.invites, []);
  return Array.isArray(data) ? data : [];
}

function saveOpenTestParticipants(list) {
  // This file receives frequent autosaves; write atomically without creating a backup per keystroke.
  writeJson(OPEN_TEST_FILES.participants, list);
}

function saveOpenTestInvites(list) {
  updateJson(OPEN_TEST_FILES.invites, list);
}

function openTestUser(req) {
  const id = String(req.telegramUser.id);
  return openTestParticipants().find(p => String(p.telegramId) === id) || {
    telegramId: id,
    name: [req.telegramUser.first_name, req.telegramUser.last_name].filter(Boolean).join(" "),
    createdAt: new Date().toISOString(),
    referralVerified: false,
    attempts: {}
  };
}

function isTelegramMember(member) {
  if (!member) return false;
  if (member.status === "creator" || member.status === "administrator" || member.status === "member") return true;
  return member.status === "restricted" && member.is_member === true;
}

app.get("/api/open-tests/status", requireParticipant, (req, res) => {
  const user = openTestUser(req);
  const variants = openTestVariants().filter(v => v.enabled || Boolean(user.attempts?.[v.id]));
  const now = Date.now();
  const attempts = user.attempts || {};
  res.json({
    referralVerified: Boolean(user.referralVerified),
    variants: variants.map(v => {
      const attempt = attempts[v.id] || null;
      const completedAt = attempt?.completedAt || null;
      const expiresAt = attempt?.analysisExpiresAt || null;
      const analysisOpen = Boolean(completedAt && expiresAt && now < new Date(expiresAt).getTime());
      return {
        id: v.id,
        title: v.title,
        questionCount: (v.questions || []).length,
        status: attempt?.status || "not_started",
        completedAt,
        analysisExpiresAt: expiresAt,
        analysisOpen,
        certificateSerial: attempt?.certificateSerial || null,
        resultAvailable: analysisOpen,
        certificateUrl: attempt?.certificateSerial ? ("/api/open-tests/certificate/" + attempt.certificateSerial) : null
      };
    })
  });
});

app.post("/api/open-tests/invite", requireParticipant, async (req, res) => {
  if (!bot) return res.status(503).json({ error: "Telegram-бот сейчас недоступен." });
  try {
    const userId = String(req.telegramUser.id);
    let users = openTestParticipants();
    let user = users.find(p => String(p.telegramId) === userId);
    if (!user) {
      user = {
        telegramId: userId,
        name: [req.telegramUser.first_name, req.telegramUser.last_name].filter(Boolean).join(" "),
        createdAt: new Date().toISOString(),
        referralVerified: false,
        attempts: {}
      };
      users.push(user);
      saveOpenTestParticipants(users);
    }
    if (user.referralVerified) return res.json({ verified: true });
    const invites = openTestInvites();
    const existing = invites.find(i => String(i.inviterTelegramId) === userId && !i.usedAt && i.method === "bot_deep_link");
    const me = await bot.getMe();
    if (!me.username) throw new Error("У бота не задан username.");
    const inviteLink = existing?.inviteLink || `https://t.me/${me.username}?start=ref_${userId}`;
    if (!existing) {
      invites.forEach(i => {
        if (String(i.inviterTelegramId) === userId && !i.usedAt) i.usedAt = new Date().toISOString();
      });
      invites.push({
        inviteLink,
        inviterTelegramId: userId,
        createdAt: new Date().toISOString(),
        method: "bot_deep_link",
        usedAt: null
      });
      saveOpenTestInvites(invites);
    }
    res.json({ inviteLink, verified: false });
  } catch (error) {
    console.error("Open-test invite error:", error.message);
    res.status(500).json({
      error: "Не удалось создать ссылку. Проверьте права бота в канале @law_basicss."
    });
  }
});

app.get("/api/admin/open-tests/variants", requireAdmin, (req, res) => {
  res.json(openTestVariants().map(v => ({
    id: v.id,
    title: v.title,
    enabled: Boolean(v.enabled),
    questionCount: (v.questions || []).length,
    testCount: (v.questions || []).filter(q => q.type === "test").length,
    openCount: (v.questions || []).filter(q => q.type === "open").length,
    calibratedItems: (v.questions || []).filter(q => q.type === "test" && q.difficultyCalibrated === true).length
  })));
});

app.post("/api/admin/open-tests/variants", requireAdmin, (req, res) => {
  const title = String(req.body?.title || "").trim();
  const incoming = req.body?.questions;
  if (!title || title.length > 160 || !Array.isArray(incoming)) {
    return res.status(400).json({ error: "Укажите название и массив questions." });
  }
  const tests = incoming.filter(q => q?.type === "test");
  const opens = incoming.filter(q => q?.type === "open");
  if (incoming.length !== 45 || tests.length !== 35 || opens.length !== 10) {
    return res.status(400).json({ error: "Вариант должен содержать ровно 45 вопросов: 35 тестовых и 10 открытых." });
  }
  const questionIds = new Set();
  for (const [index, q] of incoming.entries()) {
    if (!q.text || typeof q.text !== "string" || q.text.length > 20000) {
      return res.status(400).json({ error: "У вопроса №" + (index + 1) + " отсутствует текст или он слишком длинный." });
    }
    const questionId = String(q.id || ("question-" + (index + 1))).trim();
    if (!/^[A-Za-z0-9_-]{3,120}$/.test(questionId) || questionIds.has(questionId)) {
      return res.status(400).json({ error: "У вопроса №" + (index + 1) + " некорректный или повторяющийся ID." });
    }
    questionIds.add(questionId);
    if (q.type === "test" && q.difficultyCalibrated === true && !Number.isFinite(Number(q.difficulty))) {
      return res.status(400).json({ error: "Укажите числовой difficulty для откалиброванного вопроса №" + (index + 1) + "." });
    }
    if (q.type === "test" && (
      !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 10 ||
      q.options.some(option => typeof option !== "string" || !option.trim() || option.length > 1000) ||
      !Number.isInteger(q.correctIndex) || q.correctIndex < 0 || q.correctIndex >= q.options.length
    )) {
      return res.status(400).json({ error: "Проверьте варианты и правильный ответ в вопросе №" + (index + 1) + "." });
    }
    if (q.type === "open" && !String(q.expectedAnswer || "").trim() && !(Array.isArray(q.expectedAnswers) && q.expectedAnswers.some(value => String(value).trim()))) {
      return res.status(400).json({ error: "Добавьте эталонный ответ для открытого вопроса №" + (index + 1) + "." });
    }
    if (q.type === "open" && (!Number.isFinite(Number(q.maxPoints || 1)) || Number(q.maxPoints || 1) <= 0 || Number(q.maxPoints || 1) > 100)) {
      return res.status(400).json({ error: "Укажите корректный maxPoints для открытого вопроса №" + (index + 1) + "." });
    }
  }
  const variants = openTestVariants();
  const id = String(req.body?.id || ("open-" + crypto.randomBytes(5).toString("hex"))).trim();
  if (!/^[A-Za-z0-9_-]{3,80}$/.test(id)) {
    return res.status(400).json({ error: "ID варианта должен содержать 3–80 латинских букв, цифр, дефисов или подчёркиваний." });
  }
  const existingIndex = variants.findIndex(v => v.id === id);
  const hasAttempts = openTestParticipants().some(user => Boolean(user.attempts?.[id]));
  if (existingIndex >= 0 && hasAttempts) {
    return res.status(409).json({ error: "По этому варианту уже начались попытки. Создай новый вариант с другим ID, чтобы не менять результаты участников." });
  }
  const variant = {
    id,
    title,
    enabled: Boolean(req.body?.enabled),
    questions: incoming.map((q, index) => ({
      id: String(q.id || (id + "-q" + (index + 1))),
      type: q.type,
      text: String(q.text),
      options: q.type === "test" ? q.options.map(String) : undefined,
      correctIndex: q.type === "test" ? Number(q.correctIndex) : undefined,
      expectedAnswer: q.type === "open" ? String(q.expectedAnswer || q.expectedAnswers?.[0] || "").trim() : undefined,
      expectedAnswers: q.type === "open" && Array.isArray(q.expectedAnswers) ? q.expectedAnswers.map(String) : undefined,
      maxPoints: q.type === "open" ? Number(q.maxPoints || 1) : undefined,
      difficulty: q.type === "test" && Number.isFinite(Number(q.difficulty)) ? Number(q.difficulty) : 0,
      difficultyCalibrated: q.type === "test" && q.difficultyCalibrated === true
    })),
    updatedAt: new Date().toISOString()
  };
  if (existingIndex >= 0) variants[existingIndex] = variant;
  else variants.push(variant);
  updateJson(OPEN_TEST_FILES.variants, variants);
  res.json({ success: true, id, title, enabled: variant.enabled, questionCount: variant.questions.length });
});

app.get("/api/admin/open-tests/channel-check", requireAdmin, async (req, res) => {
  if (!bot) return res.status(503).json({ ok: false, message: "BOT_TOKEN не настроен." });
  try {
    const [chat, me, webhookInfo] = await Promise.all([
      bot.getChat(OPEN_TEST_CHANNEL),
      bot.getMe(),
      bot.getWebHookInfo()
    ]);
    const member = await bot.getChatMember(chat.id, me.id);
    const canInvite = member.status === "creator" || member.can_invite_users === true;
    const isAdmin = ["creator", "administrator"].includes(member.status);
    res.json({
      ok: isAdmin && canInvite && telegramDiagnostics.pollingStarted && !webhookInfo?.url,
      channel: chat.title || OPEN_TEST_CHANNEL,
      botUsername: me.username || null,
      botStatus: member.status,
      canInviteUsers: canInvite,
      pollingStarted: telegramDiagnostics.pollingStarted,
      pollingError: telegramDiagnostics.pollingError,
      webhookConfigured: Boolean(webhookInfo?.url),
      pendingUpdateCount: webhookInfo?.pending_update_count || 0,
      lastChatMemberUpdateAt: telegramDiagnostics.lastChatMemberUpdateAt,
      lastChatMemberUpdate: telegramDiagnostics.lastChatMemberUpdate,
      lastJoinRequestUpdateAt: telegramDiagnostics.lastJoinRequestUpdateAt,
      lastJoinRequestUpdate: telegramDiagnostics.lastJoinRequestUpdate,
      message: !isAdmin ? "Бот не является администратором канала." :
        !canInvite ? "У бота нет права приглашать пользователей." :
        webhookInfo?.url ? "У Telegram всё ещё настроен webhook; polling может не получать обновления." :
        !telegramDiagnostics.pollingStarted ? "Long polling не запущен." :
        "Бот — администратор, право приглашения есть, webhook отключён, polling запущен."
    });
  } catch (error) {
    res.status(200).json({
      ok: false,
      message: "Не удалось проверить Telegram. Проверьте username канала и права бота.",
      detail: error.message,
      pollingStarted: telegramDiagnostics.pollingStarted,
      pollingError: telegramDiagnostics.pollingError
    });
  }
});


// OPEN TESTING — independent attempts, Rasch results and certificates
const OPEN_CERT_DIR = path.join(DATA_DIR, "open-test-certificates");
fs.mkdirSync(OPEN_CERT_DIR, { recursive: true });
const OPEN_CERT_DOWNLOAD_TICKETS = new Map();
function saveOpenTestUser(user) {
  const list = openTestParticipants();
  const index = list.findIndex(p => String(p.telegramId) === String(user.telegramId));
  if (index >= 0) list[index] = user; else list.push(user);
  saveOpenTestParticipants(list);
}
function getOpenTestUserByTelegramId(id) {
  return openTestParticipants().find(p => String(p.telegramId) === String(id));
}
function normalizeOpenAnswer(value) {
  return String(value ?? "").normalize("NFKC").toLocaleLowerCase("ru-RU")
    .replace(/ё/g, "е").replace(/[«»"' \`]/g, "")
    .replace(/[^\p{L}\p{N}%\- ]/gu, " ").replace(/\s+/g, " ").trim();
}
function isOpenAnswerCorrect(question, answer) {
  const submitted = normalizeOpenAnswer(answer);
  if (!submitted) return false;
  // Always include the primary expected answer as well as its accepted aliases.
  // This prevents the main answer from being accidentally ignored when aliases exist.
  const expected = [
    question.expectedAnswer,
    ...(Array.isArray(question.expectedAnswers) ? question.expectedAnswers : [])
  ]
    .filter(value => String(value ?? "").trim())
    .map(normalizeOpenAnswer)
    .filter(Boolean);
  return expected.includes(submitted);
}
function estimateOpenTestRasch(testQuestions, answers) {
  const items = testQuestions.map(q => ({
    b: Number.isFinite(Number(q.difficulty)) ? Number(q.difficulty) : 0,
    y: String(answers[q.id]) === String(q.correctIndex) ? 1 : 0
  }));
  let theta = 0;
  for (let step = 0; step < 40; step++) {
    let gradient = -theta, information = 1;
    for (const item of items) {
      const p = 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, theta - item.b))));
      gradient += item.y - p;
      information += p * (1 - p);
    }
    const change = gradient / information;
    theta += change;
    if (Math.abs(change) < 0.00001) break;
  }
  return Number(theta.toFixed(3));
}
function nationalCertificateLevel(score) {
  if (score > 70) return "A+";
  if (score >= 65) return "A";
  if (score >= 60) return "B+";
  if (score >= 55) return "B";
  if (score >= 50) return "C+";
  if (score >= 46) return "C";
  return "Порог не достигнут";
}
function openTestAttemptSummary(variant, attempt) {
  const questions = variant.questions || [];
  const tests = questions.filter(q => q.type === "test");
  const opens = questions.filter(q => q.type === "open");
  const testCorrect = tests.filter(q => String(attempt.answers?.[q.id]) === String(q.correctIndex)).length;
  const openCorrect = opens.filter(q => isOpenAnswerCorrect(q, attempt.answers?.[q.id])).length;
  const totalCorrect = testCorrect + openCorrect;
  const total = questions.length;
  const percent = Number((totalCorrect / Math.max(1, total) * 100).toFixed(2));
  // Transparent linear mock conversion to the 0–75 score range; not official Rasch equating.
  const score75 = Number((totalCorrect / Math.max(1, total) * 75).toFixed(2));
  const theta = estimateOpenTestRasch(tests, attempt.answers || {});
  const calibrated = tests.length > 0 && tests.every(q => q.difficultyCalibrated === true);
  return {
    theta, testCorrect, testTotal: tests.length, openCorrect, openTotal: opens.length,
    totalCorrect, total, percent, score75,
    grade: nationalCertificateLevel(score75),
    scoreMethod: "Линейный пробный пересчёт сырого результата в диапазон 0–75; не официальное Rasch-шкалирование",
    calibrated,
    scoringNote: calibrated
      ? "Параметры заданий отмечены как калиброванные; соответствие шкале 0–75 всё равно требует отдельного эмпирического связывания."
      : "θ — предварительная оценка по экспертным параметрам. Балл 0–75 рассчитан линейно по доле правильных ответов и не является официальным Rasch-баллом."
  };
}
function validOpenCertificateSerial(serial) {
  return /^LMM-OPEN-[A-F0-9]{10}$/.test(String(serial || ""));
}
async function generateOpenTestCertificate(user, variant, attempt) {
  const serial = attempt.certificateSerial;
  if (!validOpenCertificateSerial(serial)) throw new Error("Некорректный номер сертификата.");
  const file = path.join(OPEN_CERT_DIR, serial + ".pdf");
  const verifyUrl = WEBAPP_URL.replace(/\/$/, "") + "/api/open-tests/certificate/verify/" + serial;
  const qr = await QRCode.toDataURL(verifyUrl);
  const font = findCertificateFont();
  if (!font) throw new Error("Не найден шрифт DejaVu Sans для корректного отображения кириллицы в сертификате.");
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", layout: "landscape", margins: { top: 50, bottom: 50, left: 60, right: 60 } });
    const stream = fs.createWriteStream(file);
    stream.on("finish", () => resolve(file));
    stream.on("error", reject);
    doc.on("error", reject);
    doc.pipe(stream);
    const width = doc.page.width;
    doc.font(font);
    doc.rect(22, 22, width - 44, doc.page.height - 44).lineWidth(3).stroke("#C49B51");
    doc.rect(31, 31, width - 62, doc.page.height - 62).lineWidth(0.8).stroke("#C49B51");
    doc.fillColor("#101B33").fontSize(28).text("LAW MAP", 0, 70, { align: "center" });
    doc.fillColor("#C49B51").fontSize(32).text("СЕРТИФИКАТ", 0, 115, { align: "center" });
    doc.fillColor("#555555").fontSize(13).text("О ПРОХОЖДЕНИИ ТЕСТИРОВАНИЯ", 0, 153, { align: "center" });
    doc.fillColor("#222222").fontSize(14).text("Настоящий сертификат выдан", 0, 190, { align: "center" });
    doc.fillColor("#101B33").fontSize(24).text(user.name || "Участник", 65, 220, { width: width - 130, align: "center" });
    doc.fillColor("#444444").fontSize(13).text("за прохождение теста: " + variant.title, 75, 265, { width: width - 150, align: "center" });
    doc.fillColor("#101B33").fontSize(16).text("Пробный балл: " + attempt.result.score75 + " / 75", 0, 300, { align: "center" });
    doc.fontSize(14).text("Ориентировочная категория: " + attempt.result.grade, 0, 328, { align: "center" });
    doc.fontSize(11).text("Правильных ответов: " + attempt.result.totalCorrect + " из " + attempt.result.total + " (" + attempt.result.percent + "%)", 0, 354, { align: "center" });
    doc.fontSize(10).text("Rasch θ (предварительно): " + attempt.result.theta, 0, 376, { align: "center" });
    doc.fontSize(8).fillColor("#777777").text("Балл 0–75 рассчитан линейно и не является официальным Rasch-шкалированием", 0, 395, { align: "center" });
    doc.fillColor("#222222").fontSize(10).text("Номер сертификата: " + serial, 65, 420);
    doc.text("Дата: " + new Date(attempt.completedAt).toLocaleDateString("ru-RU", { timeZone: "Asia/Tashkent" }), 65, 438);
    doc.image(qr, width - 145, 400, { width: 75, height: 75 });
    doc.fontSize(8).fillColor("#777777").text("Отсканируйте QR-код для проверки", width - 190, 480, { width: 165, align: "center" });
    doc.end();
  });
}
function getEnabledOpenVariant(id) { return openTestVariants().find(v => v.id === id && v.enabled); }
function getOpenAttempt(user, variantId) { return user?.attempts?.[variantId] || null; }
function analysisIsOpen(attempt) {
  return Boolean(attempt?.completedAt && attempt?.analysisExpiresAt && Date.now() < new Date(attempt.analysisExpiresAt).getTime());
}
app.post("/api/open-tests/:variantId/start", requireParticipant, (req, res) => {
  const variant = openTestVariants().find(v => v.id === req.params.variantId);
  if (!variant) return res.status(404).json({ error: "Вариант не найден." });
  const user = getOpenTestUserByTelegramId(req.telegramUser.id);
  if (!user?.referralVerified) return res.status(403).json({ error: "Сначала подтверди приглашение одного человека в канал." });
  user.attempts = user.attempts || {};
  let attempt = user.attempts[variant.id];
  if (!variant.enabled && !attempt) return res.status(404).json({ error: "Этот вариант сейчас не опубликован." });
  if (attempt?.status === "completed") return res.status(409).json({ error: "Этот вариант уже завершён.", completed: true });
  if (!attempt) {
    attempt = { status: "in_progress", startedAt: new Date().toISOString(), answers: {} };
    user.attempts[variant.id] = attempt;
    saveOpenTestUser(user);
  }
  res.json({
    success: true, startedAt: attempt.startedAt,
    questions: variant.questions.map(q => ({ id: q.id, type: q.type, text: q.text, options: q.type === "test" ? q.options : undefined })),
    answers: attempt.answers || {}
  });
});
function validateOpenTestAnswers(variant, incoming) {
  if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
    return { error: "Некорректные ответы." };
  }
  const allowed = new Map((variant.questions || []).map(q => [q.id, q]));
  const answers = {};
  for (const [id, value] of Object.entries(incoming)) {
    const question = allowed.get(id);
    if (!question) return { error: "Обнаружен неизвестный вопрос: " + id };
    const answer = String(value ?? "");
    if (answer.length > 20000) return { error: "Ответ слишком длинный." };
    if (question.type === "test" && answer !== "") {
      const selected = Number(answer);
      if (!Number.isInteger(selected) || selected < 0 || selected >= (question.options || []).length) {
        return { error: "Некорректный вариант ответа: " + question.id };
      }
      answers[id] = String(selected);
    } else if (question.type === "open") {
      answers[id] = answer;
    } else if (question.type === "test") {
      answers[id] = "";
    } else {
      return { error: "Неизвестный тип вопроса: " + question.id };
    }
  }
  return { answers };
}
app.put("/api/open-tests/:variantId/answers", requireParticipant, (req, res) => {
  const variant = openTestVariants().find(v => v.id === req.params.variantId);
  if (!variant) return res.status(404).json({ error: "Вариант недоступен." });
  const user = getOpenTestUserByTelegramId(req.telegramUser.id);
  const attempt = getOpenAttempt(user, variant.id);
  if (!attempt || attempt.status !== "in_progress") return res.status(409).json({ error: "Активная попытка не найдена." });
  const checked = validateOpenTestAnswers(variant, req.body?.answers);
  if (checked.error) return res.status(400).json({ error: checked.error });
  attempt.answers = { ...(attempt.answers || {}), ...checked.answers };
  user.attempts[variant.id] = attempt;
  saveOpenTestUser(user);
  res.json({ success: true, saved: Object.keys(attempt.answers).length });
});
app.post("/api/open-tests/:variantId/finish", requireParticipant, async (req, res) => {
  const variant = openTestVariants().find(v => v.id === req.params.variantId);
  if (!variant) return res.status(404).json({ error: "Вариант недоступен." });
  const user = getOpenTestUserByTelegramId(req.telegramUser.id);
  const attempt = getOpenAttempt(user, variant.id);
  if (!attempt || attempt.status !== "in_progress") return res.status(409).json({ error: "Активная попытка не найдена." });
  if (req.body?.answers !== undefined) {
    const checked = validateOpenTestAnswers(variant, req.body.answers);
    if (checked.error) return res.status(400).json({ error: checked.error });
    attempt.answers = { ...(attempt.answers || {}), ...checked.answers };
  }
  const storedAnswers = validateOpenTestAnswers(variant, attempt.answers || {});
  if (storedAnswers.error) return res.status(409).json({ error: "Сохранённые ответы требуют проверки: " + storedAnswers.error });
  attempt.answers = storedAnswers.answers;
  const completedAt = new Date();
  attempt.status = "completed";
  attempt.completedAt = completedAt.toISOString();
  attempt.analysisExpiresAt = new Date(completedAt.getTime() + OPEN_TEST_ANALYSIS_HOURS * 3600000).toISOString();
  attempt.result = openTestAttemptSummary(variant, attempt);
  attempt.certificateSerial = "LMM-OPEN-" + crypto.randomBytes(5).toString("hex").toUpperCase();
  try {
    await generateOpenTestCertificate(user, variant, attempt);
    user.attempts[variant.id] = attempt;
    saveOpenTestUser(user);
    res.json({
      success: true, result: attempt.result, completedAt: attempt.completedAt,
      analysisExpiresAt: attempt.analysisExpiresAt, certificateSerial: attempt.certificateSerial,
      certificateUrl: "/api/open-tests/certificate/" + attempt.certificateSerial
    });
  } catch (error) {
    console.error("Open-test certificate error:", error);
    attempt.status = "in_progress";
    delete attempt.completedAt; delete attempt.analysisExpiresAt; delete attempt.result; delete attempt.certificateSerial;
    res.status(500).json({ error: "Не удалось создать сертификат. Ответы сохранены, попробуй завершить попытку ещё раз." });
  }
});
app.get("/api/open-tests/:variantId/result", requireParticipant, (req, res) => {
  const user = getOpenTestUserByTelegramId(req.telegramUser.id);
  const attempt = getOpenAttempt(user, req.params.variantId);
  if (!attempt || attempt.status !== "completed") return res.status(404).json({ error: "Завершённый результат не найден." });
  if (!analysisIsOpen(attempt)) return res.status(410).json({ error: "72 часа на просмотр результата и анализа истекли." });
  const variant = openTestVariants().find(v => v.id === req.params.variantId);
  res.json({
    result: attempt.result, completedAt: attempt.completedAt, analysisExpiresAt: attempt.analysisExpiresAt,
    certificateSerial: attempt.certificateSerial || null,
    analysis: (variant?.questions || []).map(q => ({
      id: q.id, type: q.type, text: q.text, options: q.type === "test" ? q.options : undefined,
      correctIndex: q.type === "test" ? q.correctIndex : undefined,
      expectedAnswer: q.type === "open" ? q.expectedAnswer : undefined,
      expectedAnswers: q.type === "open" ? q.expectedAnswers : undefined,
      answer: attempt.answers?.[q.id] ?? "",
      correct: q.type === "test"
        ? String(attempt.answers?.[q.id]) === String(q.correctIndex)
        : isOpenAnswerCorrect(q, attempt.answers?.[q.id])
    }))
  });
});
app.post("/api/open-tests/certificate/:serial/ticket", requireParticipant, (req, res) => {
  const user = getOpenTestUserByTelegramId(req.telegramUser.id);
  const attempt = Object.values(user?.attempts || {}).find(a => a.certificateSerial === req.params.serial);
  if (!attempt || attempt.status !== "completed" || !validOpenCertificateSerial(req.params.serial)) {
    return res.status(404).json({ error: "Сертификат не найден." });
  }
  const file = path.join(OPEN_CERT_DIR, req.params.serial + ".pdf");
  if (!fs.existsSync(file)) return res.status(404).json({ error: "Файл сертификата не найден." });
  const token = crypto.randomBytes(32).toString("hex");
  OPEN_CERT_DOWNLOAD_TICKETS.set(token, { serial: req.params.serial, expiresAt: Date.now() + 5 * 60 * 1000 });
  res.json({ downloadUrl: "/api/open-tests/certificate/file/" + token });
});
app.get("/api/open-tests/certificate/file/:token", (req, res) => {
  const ticket = OPEN_CERT_DOWNLOAD_TICKETS.get(req.params.token);
  if (!ticket || ticket.expiresAt < Date.now()) {
    OPEN_CERT_DOWNLOAD_TICKETS.delete(req.params.token);
    return res.status(403).send("Ссылка на скачивание истекла. Нажмите «Скачать сертификат» ещё раз.");
  }
  const file = path.join(OPEN_CERT_DIR, ticket.serial + ".pdf");
  if (!fs.existsSync(file)) return res.status(404).send("Файл сертификата не найден.");
  res.setHeader("Cache-Control", "no-store");
  res.download(file, ticket.serial + ".pdf");
});
app.get("/api/open-tests/certificate/:serial", requireParticipant, (req, res) => {
  const user = getOpenTestUserByTelegramId(req.telegramUser.id);
  const attempt = Object.values(user?.attempts || {}).find(a => a.certificateSerial === req.params.serial);
  if (!attempt || !validOpenCertificateSerial(req.params.serial)) return res.status(404).json({ error: "Сертификат не найден." });
  const file = path.join(OPEN_CERT_DIR, req.params.serial + ".pdf");
  if (!fs.existsSync(file)) return res.status(404).json({ error: "Файл сертификата не найден." });
  res.download(file);
});
app.get("/api/open-tests/certificate/verify/:serial", (req, res) => {
  const serial = req.params.serial;
  if (!validOpenCertificateSerial(serial)) return res.status(400).json({ valid: false });
  const user = openTestParticipants().find(p =>
    Object.values(p.attempts || {}).some(a => a.certificateSerial === serial && a.status === "completed")
  );
  if (!user) return res.status(404).json({ valid: false, message: "Сертификат не найден." });
  const variantId = Object.keys(user.attempts).find(id => user.attempts[id].certificateSerial === serial);
  const variant = openTestVariants().find(v => v.id === variantId);
  const attempt = user.attempts[variantId];
  res.json({
    valid: true, project: "LAW MAP — Открытое тестирование",
    participant: user.name, variant: variant?.title || "Вариант",
    serial, score75: attempt.result?.score75 ?? null,
    grade: attempt.result?.grade || null,
    totalCorrect: attempt.result?.totalCorrect ?? null,
    total: attempt.result?.total ?? null,
    theta: attempt.result?.theta, completedAt: attempt.completedAt
  });
});
app.get("/api/admin/open-tests/attempts", requireAdmin, (req, res) => {
  const variants = openTestVariants(), rows = [];
  for (const user of openTestParticipants()) {
    for (const [variantId, attempt] of Object.entries(user.attempts || {})) {
      const variant = variants.find(v => v.id === variantId);
      rows.push({
        telegramId: user.telegramId, name: user.name, variantId,
        variantTitle: variant?.title || variantId, status: attempt.status,
        startedAt: attempt.startedAt || null, completedAt: attempt.completedAt || null,
        analysisExpiresAt: attempt.analysisExpiresAt || null, analysisOpen: analysisIsOpen(attempt),
        result: attempt.result || null, certificateSerial: attempt.certificateSerial || null
      });
    }
  }
  res.json(rows);
});
app.patch("/api/admin/open-tests/variants/:id", requireAdmin, (req, res) => {
  const variants = openTestVariants(), variant = variants.find(v => v.id === req.params.id);
  if (!variant) return res.status(404).json({ error: "Вариант не найден." });
  if (typeof req.body?.enabled !== "boolean") return res.status(400).json({ error: "Укажи enabled: true или false." });
  variant.enabled = req.body.enabled;
  variant.updatedAt = new Date().toISOString();
  updateJson(OPEN_TEST_FILES.variants, variants);
  res.json({ success: true, id: variant.id, enabled: variant.enabled });
});

app.get("/api/config", (req, res) => {
  res.json({
    title: CONFIG.title,
    totalQuestions: CONFIG.totalQuestions,
    testQuestions: CONFIG.testQuestions,
    openQuestions: CONFIG.openQuestions,
    durationMinutes: CONFIG.durationMinutes,
    language: "ru"
  });
});

app.get("/api/exam/state", (req, res) => {
  res.json(getSchedule());
});

app.get("/api/registration/status", (req, res) => {
  const schedule = getSchedule();

  res.json({
    ...schedule,
    open: schedule.status === "registration"
  });
});

// ==================================================
// REGISTRATION
// ==================================================

app.post("/api/register", requireParticipant, (req, res) => {
  const schedule = getSchedule();
  const telegramId = String(req.telegramUser.id);
  const list = participants();

  const existing = list.find(
    p => String(p.telegramId) === telegramId
  );

  if (existing) {
    return res.json({
      success: true,
      participant: {
        id: existing.id,
        name: existing.name,
        status: existing.status
      }
    });
  }

  if (schedule.status !== "registration") {
    return res.status(403).json({
      error: "Регистрация сейчас закрыта.",
      schedule
    });
  }

  const name = String(req.body?.name || "").trim();
  const contact = String(req.body?.contact || "").trim();

  if (name.length < 3 || name.length > 120) {
    return res.status(400).json({
      error: "Укажи корректное ФИО."
    });
  }

  if (!contact || contact.length > 120) {
    return res.status(400).json({
      error: "Укажи корректные контактные данные."
    });
  }

  const participant = {
    id: crypto.randomUUID(),
    telegramId,
    name,
    contact,
    registeredAt: new Date().toISOString(),
    status: "registered",
    answers: {},
    examQuestionIds: [],
    examStartedAt: null,
    completedAt: null,
    certificateSerial: null,
    openScores: {},
    published: false,
    finalScore: null,
    grade: null
  };

  list.push(participant);
  saveAllParticipants(list);

  res.status(201).json({
    success: true,
    participant: {
      id: participant.id,
      name: participant.name,
      status: participant.status
    }
  });
});

// ==================================================
// PARTICIPANT PROFILE AND RESULT
// ==================================================

app.get("/api/participant/me", requireParticipant, (req, res) => {
  const participant = findParticipant(req.telegramUser.id);

  if (!participant) {
    return res.json({ registered: false });
  }

  res.json({
    registered: true,
    participant: {
      id: participant.id,
      name: participant.name,
      status: participant.status,
      registeredAt: participant.registeredAt,
      completedAt: participant.completedAt || null,
      certificateSerial: participant.certificateSerial || null,
      published: Boolean(participant.published)
    }
  });
});

app.get("/api/participant/result", requireParticipant, (req, res) => {
  const participant = findParticipant(req.telegramUser.id);

  if (!participant || participant.status !== "completed") {
    return res.status(404).json({
      error: "Результат пока недоступен."
    });
  }

  if (!participant.published) {
    return res.json({
      published: false,
      message: "Результаты ещё проверяются."
    });
  }

  res.json({
    published: true,
    score: participant.finalScore,
    grade: participant.grade,
    testScore: participant.testScore,
    openScore: participant.finalOpenScore,
    certificateSerial: participant.certificateSerial,
    publishedAt: participant.publishedAt,
    certificateUrl:
      `/api/certificate/download/${participant.certificateSerial}`
  });
});

// ==================================================
// EXAM QUESTIONS
// ==================================================

app.get("/api/exam/questions", requireParticipant, (req, res) => {
  const schedule = getSchedule();

  if (schedule.status !== "running") {
    return res.status(403).json({
      error: "Экзамен ещё не начался или уже завершён.",
      schedule
    });
  }

  const list = participants();

  const index = list.findIndex(
    p => String(p.telegramId) === String(req.telegramUser.id)
  );

  if (index < 0) {
    return res.status(403).json({
      error: "Сначала пройди регистрацию."
    });
  }

  const participant = list[index];

  if (participant.status === "completed") {
    return res.status(403).json({
      error: "Экзамен уже завершён."
    });
  }

  try {
    createExamForParticipant(participant);
    participant.status = "in_progress";

    list[index] = participant;
    saveAllParticipants(list);
  } catch (error) {
    return res.status(500).json({
      error: error.message
    });
  }

  const all = questions();

  const selected = participant.examQuestionIds
    .map(id => all.find(q => q.id === id))
    .filter(Boolean)
    .map(publicQuestion);

  const endTime =
    new Date(CONFIG.examStart).getTime() +
    CONFIG.durationMinutes * 60000;

  const deadline = new Date(endTime).toISOString();

  res.json({
    questions: selected,
    answers: participant.answers || {},
    participant: {
      id: participant.id,
      name: participant.name,
      status: participant.status
    },
    startedAt: participant.examStartedAt,
    endTime: deadline,
    deadline,
    serverTime: new Date().toISOString()
  });
});

// ==================================================
// SAVE ANSWER
// ==================================================

app.post("/api/exam/answer", requireParticipant, (req, res) => {
  if (getSchedule().status !== "running") {
    return res.status(403).json({
      error: "Время экзамена истекло."
    });
  }

  const list = participants();

  const index = list.findIndex(
    p => String(p.telegramId) === String(req.telegramUser.id)
  );

  if (index < 0) {
    return res.status(404).json({
      error: "Участник не найден."
    });
  }

  const participant = list[index];

  if (participant.status === "completed") {
    return res.status(403).json({
      error: "Экзамен уже завершён."
    });
  }

  const { questionId, answer } = req.body || {};

  if (!participant.examQuestionIds?.includes(questionId)) {
    return res.status(400).json({
      error: "Неизвестный вопрос."
    });
  }

  if (
    typeof answer !== "string" &&
    typeof answer !== "number"
  ) {
    return res.status(400).json({
      error: "Некорректный ответ."
    });
  }

  const question = questions().find(q => q.id === questionId);

  if (!question) {
    return res.status(400).json({
      error: "Вопрос не найден в базе."
    });
  }

  if (question.type === "test") {
    const numericAnswer = Number(answer);

    if (
      !Number.isInteger(numericAnswer) ||
      numericAnswer < 0 ||
      numericAnswer >= question.options.length
    ) {
      return res.status(400).json({
        error: "Некорректный вариант ответа."
      });
    }

    participant.answers = participant.answers || {};
    participant.answers[questionId] = String(numericAnswer);
  } else {
    if (String(answer).length > 20000) {
      return res.status(400).json({
        error: "Ответ слишком длинный."
      });
    }

    participant.answers = participant.answers || {};
    participant.answers[questionId] = String(answer);
  }

  list[index] = participant;
  saveAllParticipants(list);

  res.json({ success: true });
});

// ==================================================
// FINISH EXAM
// ==================================================

app.post("/api/exam/finish", requireParticipant, (req, res) => {
  const schedule = getSchedule();

  if (
    schedule.status !== "running" &&
    schedule.status !== "finished"
  ) {
    return res.status(403).json({
      error: "Экзамен сейчас недоступен."
    });
  }

  const list = participants();

  const index = list.findIndex(
    p => String(p.telegramId) === String(req.telegramUser.id)
  );

  if (index < 0) {
    return res.status(404).json({
      error: "Участник не найден."
    });
  }

  const participant = list[index];

  if (participant.status !== "completed") {
    if (!participant.examQuestionIds?.length) {
      return res.status(400).json({
        error: "Попытка не найдена. Экзамен не был начат."
      });
    }

    // Save any answers included in the finish request.
    const submittedAnswers = req.body?.answers || {};

    for (const [questionId, answer] of Object.entries(submittedAnswers)) {
      if (!participant.examQuestionIds.includes(questionId)) continue;

      const question = questions().find(q => q.id === questionId);
      if (!question) continue;

      if (question.type === "test") {
        const numericAnswer = Number(answer);

        if (
          Number.isInteger(numericAnswer) &&
          numericAnswer >= 0 &&
          numericAnswer < question.options.length
        ) {
          participant.answers[questionId] = String(numericAnswer);
        }
      } else if (String(answer).length <= 20000) {
        participant.answers[questionId] = String(answer);
      }
    }

    participant.status = "completed";
    participant.completedAt = new Date().toISOString();
    participant.published = false;
    participant.finalScore = null;
    participant.grade = null;
  }

  list[index] = participant;
  saveAllParticipants(list);
  syncResult(participant);

  res.json({
    success: true,
    completed: true,
    published: Boolean(participant.published),
    message: participant.published
      ? "Экзамен завершён. Результаты опубликованы."
      : "Экзамен завершён. Ожидайте проверки и публикации результатов."
  });
});

// ==================================================
// CERTIFICATE DOWNLOAD
// ==================================================

app.get(
  "/api/certificate/download/:serial",
  requireParticipant,
  (req, res) => {
    const serial = req.params.serial;

    if (!validSerial(serial)) {
      return res.status(400).json({
        error: "Некорректный номер сертификата."
      });
    }

    const participant = findParticipant(req.telegramUser.id);

    if (
      !participant ||
      !participant.published ||
      participant.certificateSerial !== serial
    ) {
      return res.status(403).json({
        error: "Сертификат пока недоступен."
      });
    }

    const file = path.join(CERT_DIR, `${serial}.pdf`);

    if (!fs.existsSync(file)) {
      return res.status(404).json({
        error: "Файл сертификата не найден."
      });
    }

    res.download(file);
  }
);

// ==================================================
// CERTIFICATE VERIFICATION
// ==================================================

app.get("/api/certificate/verify/:serial", (req, res) => {
  const serial = req.params.serial;

  if (!validSerial(serial)) {
    return res.status(400).json({
      valid: false,
      message: "Некорректный номер сертификата."
    });
  }

  const participant = participants().find(
    p =>
      p.certificateSerial === serial &&
      p.status === "completed" &&
      p.published
  );

  if (!participant) {
    return res.status(404).json({
      valid: false,
      message: "Опубликованный сертификат не найден."
    });
  }

  res.json({
    valid: true,
    project: CONFIG.title,
    participant: participant.name,
    serial: participant.certificateSerial,
    score: participant.finalScore,
    grade: participant.grade,
    completedAt: participant.completedAt,
    publishedAt: participant.publishedAt
  });
});

// ==================================================
// ADMIN LOGIN
// ==================================================

const loginAttempts = new Map();

function checkLoginLimit(req, res, next) {
  const ip = req.ip || "unknown";
  const now = Date.now();

  let record = loginAttempts.get(ip);

  if (!record || now - record.started > 15 * 60 * 1000) {
    record = {
      started: now,
      count: 0
    };
  }

  if (record.count >= 10) {
    return res.status(429).json({
      error: "Слишком много попыток. Попробуйте через 15 минут."
    });
  }

  record.count++;
  loginAttempts.set(ip, record);

  next();
}

app.post("/api/admin/login", checkLoginLimit, (req, res) => {
  if (!ADMIN_PASSWORD || !ADMIN_SESSION_SECRET) {
    return res.status(503).json({
      error: "Настрой ADMIN_PASSWORD и ADMIN_SESSION_SECRET в Railway."
    });
  }

  if (
    typeof req.body?.password !== "string" ||
    !safeEqual(req.body.password, ADMIN_PASSWORD)
  ) {
    return res.status(401).json({
      error: "Неверный пароль."
    });
  }

  setSessionCookie(res, createSession());

  res.json({ success: true });
});

app.get("/api/admin/me", (req, res) => {
  res.json({
    authenticated: verifySession(
      getCookie(req, COOKIE_NAME)
    )
  });
});

app.post("/api/admin/logout", (req, res) => {
  clearSessionCookie(res);
  res.json({ success: true });
});

// ==================================================
// ADMIN DASHBOARD
// ==================================================

app.get("/api/admin/stats", requireAdmin, (req, res) => {
  const qs = questions();
  const ps = participants();

  res.json({
    questions: qs.length,
    testQuestions: qs.filter(q => q.type === "test").length,
    openQuestions: qs.filter(q => q.type === "open").length,
    participants: ps.length,
    attempts: ps.filter(p => p.status === "completed").length,
    completed: ps.filter(p => p.status === "completed").length,
    published: ps.filter(p => p.published).length,
    pending: ps.filter(
      p => p.status === "completed" && !p.published
    ).length
  });
});

app.get("/api/admin/participants", requireAdmin, (req, res) => {
  res.json(participants().map(p => ({
    id: p.id,
    name: p.name,
    contact: p.contact,
    registeredAt: p.registeredAt,
    status: p.status,
    completedAt: p.completedAt || null,
    published: Boolean(p.published),
    certificateSerial: p.certificateSerial || null
  })));
});

app.get("/api/admin/exam", requireAdmin, (req, res) => {
  res.json({
    config: CONFIG,
    schedule: getSchedule()
  });
});

// ==================================================
// ADMIN RESULTS LIST
// ==================================================

app.get("/api/admin/results", requireAdmin, (req, res) => {
  const bank = questions();

  const completed = participants().filter(
    p => p.status === "completed"
  );

  res.json(completed.map(p => {
    const openIds = (p.examQuestionIds || []).filter(id =>
      bank.some(q => q.id === id && q.type === "open")
    );

    const reviewed = openIds.every(id =>
      p.openScores &&
      Object.prototype.hasOwnProperty.call(p.openScores, id)
    );

    return {
      participantId: p.id,
      name: p.name,
      status: p.status,
      completedAt: p.completedAt,
      published: Boolean(p.published),
      openReviewed: reviewed,
      reviewedOpenAnswers: openIds.filter(id =>
        p.openScores &&
        Object.prototype.hasOwnProperty.call(p.openScores, id)
      ).length,
      totalOpenAnswers: openIds.length,
      score: p.published ? p.finalScore : null,
      testScore: p.published ? p.testScore : null,
      openScore: p.published ? p.finalOpenScore : null,
      grade: p.published ? p.grade : null,
      certificateSerial: p.certificateSerial || null
    };
  }));
});

// ==================================================
// ADMIN REVIEW DETAILS
// ==================================================

app.get(
  "/api/admin/results/:participantId/review",
  requireAdmin,
  (req, res) => {
    const participant = findParticipantById(req.params.participantId);

    if (!participant || participant.status !== "completed") {
      return res.status(404).json({
        error: "Завершённая работа не найдена."
      });
    }

    const bank = questions();

    const assigned = (participant.examQuestionIds || [])
      .map(id => bank.find(q => q.id === id))
      .filter(Boolean);

    const openQuestions = assigned
      .filter(q => q.type === "open")
      .map(q => ({
        id: q.id,
        text: q.text,
        answer: participant.answers?.[q.id] ?? "",
        rubric: q.rubric || "",
        expectedAnswer: q.expectedAnswer || "",
        maxPoints: Number(q.maxPoints || 1),
        score: participant.openScores?.[q.id] ?? null
      }));

    const tests = assigned
      .filter(q => q.type === "test")
      .map(q => ({
        id: q.id,
        text: q.text,
        answer: participant.answers?.[q.id] ?? null,
        correctIndex: q.correctIndex,
        options: q.options || [],
        correct: String(participant.answers?.[q.id]) ===
          String(q.correctIndex)
      }));

    res.json({
      participant: {
        id: participant.id,
        name: participant.name,
        status: participant.status,
        completedAt: participant.completedAt
      },
      participantId: participant.id,
      name: participant.name,
      status: participant.status,
      published: Boolean(participant.published),
      openQuestions,
      open: openQuestions,
      tests,
      openScores: participant.openScores || {},
      testCount: tests.length
    });
  }
);

// ==================================================
// ADMIN SAVE OPEN SCORES
// ==================================================

app.put(
  "/api/admin/results/:participantId/open-scores",
  requireAdmin,
  (req, res) => {
    const participant = findParticipantById(req.params.participantId);

    if (!participant || participant.status !== "completed") {
      return res.status(404).json({
        error: "Работа не найдена."
      });
    }

    if (participant.published) {
      return res.status(409).json({
        error: "Результат уже опубликован. Изменение оценки запрещено."
      });
    }

    const incoming = req.body?.scores;

    if (
      !incoming ||
      typeof incoming !== "object" ||
      Array.isArray(incoming)
    ) {
      return res.status(400).json({
        error: "Переданы некорректные оценки."
      });
    }

    const openQuestions = getAssignedOpenQuestions(participant);
    const openIds = openQuestions.map(q => q.id);

    if (openIds.length !== CONFIG.openQuestions) {
      return res.status(400).json({
        error: "Количество открытых вопросов в попытке не соответствует настройкам."
      });
    }

    const nextScores = {
      ...(participant.openScores || {})
    };

    for (const [id, rawScore] of Object.entries(incoming)) {
      if (!openIds.includes(id)) {
        return res.status(400).json({
          error: `Вопрос ${id} не относится к этой попытке.`
        });
      }

      const question = openQuestions.find(q => q.id === id);
      const max = Number(question.maxPoints || 1);
      const score = Number(rawScore);

      if (
        !Number.isFinite(score) ||
        score < 0 ||
        score > max ||
        ![0, 0.5, 1].includes(score)
      ) {
        return res.status(400).json({
          error: "Допустимые оценки: 0, 0.5 или 1."
        });
      }

      nextScores[id] = score;
    }

    participant.openScores = nextScores;

    updateParticipant(participant);
    syncResult(participant);

    res.json({
      success: true,
      reviewed: Object.keys(nextScores).filter(
        id => openIds.includes(id)
      ).length,
      total: openIds.length
    });
  }
);

// ==================================================
// ADMIN CALCULATION PREVIEW
// ==================================================

app.post("/api/admin/results/calculate", requireAdmin, (req, res) => {
  try {
    const completed = participants().filter(
      p => p.status === "completed"
    );

    if (!completed.length) {
      return res.status(400).json({
        error: "Нет завершённых попыток."
      });
    }

    validateAllOpenAnswers(completed);

    const preview = calculateRaschPreview(completed);

    latestPreview = {
      createdAt: new Date().toISOString(),
      participantIds: completed.map(p => p.id).sort(),
      results: preview.results
    };

    res.json({
      success: true,
      method: preview.method,
      note: preview.note,
      attempts: preview.attempts,
      results: preview.results,
      preview: preview.results,
      createdAt: latestPreview.createdAt
    });
  } catch (error) {
    res.status(400).json({
      error: error.message
    });
  }
});

// ==================================================
// ADMIN PUBLISH RESULTS
// ==================================================

app.post("/api/admin/results/publish", requireAdmin, async (req, res) => {
  try {
    if (req.body?.confirmed !== true) {
      return res.status(400).json({
        error: "Для публикации требуется явное подтверждение."
      });
    }

    if (!latestPreview) {
      return res.status(409).json({
        error: "Сначала выполните предварительный расчёт."
      });
    }

    const list = participants();

    const completed = list.filter(
      p => p.status === "completed"
    );

    validateAllOpenAnswers(completed);

    const currentIds = completed.map(p => p.id).sort();

    if (
      JSON.stringify(currentIds) !==
      JSON.stringify(latestPreview.participantIds)
    ) {
      latestPreview = null;

      return res.status(409).json({
        error: "Список участников изменился. Выполните расчёт заново."
      });
    }

    // Recalculate at publication time so saved scores are current.
    const preview = calculateRaschPreview(completed);

    const updatedParticipants = [...list];
    const publishedParticipants = [];

    // Generate certificates before saving publication status.
    for (const row of preview.results) {
      const index = updatedParticipants.findIndex(
        p => p.id === row.participantId
      );

      if (index < 0) continue;

      const participant = {
        ...updatedParticipants[index],
        testScore: row.testScore,
        finalOpenScore: row.openScore,
        finalScore: row.score,
        grade: row.grade,
        published: true,
        publishedAt: new Date().toISOString()
      };

      if (!participant.certificateSerial) {
        participant.certificateSerial =
          `LMM-2026-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
      }

      await generateCertificate(participant);

      updatedParticipants[index] = participant;
      publishedParticipants.push(participant);
    }

    // Save participants and result records after all PDFs were generated.
    saveAllParticipants(updatedParticipants);

    const resultList = results();

    for (const participant of publishedParticipants) {
      syncResult(participant, resultList);
    }

    updateJson(FILES.results, resultList);

    latestPreview = null;

    // Notify participants after publication has been saved.
    if (bot) {
      for (const participant of publishedParticipants) {
        const message =
          `Опубликованы результаты LAW MAP.\n\n` +
          `Участник: ${participant.name}\n` +
          `Итоговый балл: ${participant.finalScore} / 100\n` +
          `Категория: ${participant.grade}\n\n` +
          `Сертификат доступен в приложении.`;

        await bot.sendMessage(
          participant.telegramId,
          message
        ).catch(error => {
          console.error(
            "Telegram result delivery:",
            error.message
          );
        });
      }
    }

    res.json({
      success: true,
      published: publishedParticipants.length,
      message: "Результаты опубликованы."
    });
  } catch (error) {
    console.error("Publish error:", error);

    res.status(500).json({
      error: error.message
    });
  }
});

// ==================================================
// ADMIN CERTIFICATE DOWNLOAD
// ==================================================

app.get(
  "/api/admin/certificate/:serial",
  requireAdmin,
  (req, res) => {
    const serial = req.params.serial;

    if (!validSerial(serial)) {
      return res.status(400).json({
        error: "Некорректный номер сертификата."
      });
    }

    const participant = participants().find(
      p =>
        p.certificateSerial === serial &&
        p.published
    );

    if (!participant) {
      return res.status(404).json({
        error: "Сертификат не найден."
      });
    }

    const file = path.join(CERT_DIR, `${serial}.pdf`);

    if (!fs.existsSync(file)) {
      return res.status(404).json({
        error: "PDF-файл не найден."
      });
    }

    res.download(file);
  }
);

// ==================================================
// ADMIN QUESTION VALIDATION
// ==================================================

function validateQuestion(body) {
  if (!body || !["test", "open"].includes(body.type)) {
    return "Выбери тип задания.";
  }

  if (
    typeof body.text !== "string" ||
    body.text.trim().length < 5 ||
    body.text.length > 10000
  ) {
    return "Текст задания должен содержать от 5 до 10000 символов.";
  }

  if (body.type === "test") {
    if (
      !Array.isArray(body.options) ||
      body.options.length < 2 ||
      body.options.length > 6
    ) {
      return "Для теста нужно от 2 до 6 вариантов.";
    }

    if (
      body.options.some(
        x => typeof x !== "string" || !x.trim()
      )
    ) {
      return "Проверь варианты ответа.";
    }

    if (
      !Number.isInteger(body.correctIndex) ||
      body.correctIndex < 0 ||
      body.correctIndex >= body.options.length
    ) {
      return "Укажи правильный ответ.";
    }
  }

  if (
    body.type === "open" &&
    (
      typeof body.rubric !== "string" ||
      body.rubric.trim().length < 3
    )
  ) {
    return "Добавь критерии проверки.";
  }

  return null;
}

function normalizeQuestion(body, existing = {}) {
  const question = {
    id: existing.id || crypto.randomUUID(),
    type: body.type,
    text: body.text.trim(),
    updatedAt: new Date().toISOString()
  };

  if (body.type === "test") {
    question.options = body.options.map(x => x.trim());
    question.correctIndex = body.correctIndex;
    question.explanation = String(
      body.explanation || ""
    ).trim();
  } else {
    question.rubric = body.rubric.trim();

    question.expectedAnswer = String(
      body.expectedAnswer || ""
    ).trim();

    question.maxPoints = 1;
  }

  return question;
}

// ==================================================
// ADMIN QUESTIONS CRUD
// ==================================================

app.get("/api/admin/questions", requireAdmin, (req, res) => {
  res.json(questions());
});

app.post("/api/admin/questions", requireAdmin, (req, res) => {
  const error = validateQuestion(req.body);

  if (error) {
    return res.status(400).json({ error });
  }

  const list = questions();
  const question = normalizeQuestion(req.body);

  list.push(question);
  updateJson(FILES.questions, list);

  res.status(201).json({
    success: true,
    question
  });
});

app.put("/api/admin/questions/:id", requireAdmin, (req, res) => {
  const error = validateQuestion(req.body);

  if (error) {
    return res.status(400).json({ error });
  }

  const list = questions();

  const index = list.findIndex(
    q => q.id === req.params.id
  );

  if (index < 0) {
    return res.status(404).json({
      error: "Задание не найдено."
    });
  }

  list[index] = normalizeQuestion(
    req.body,
    list[index]
  );

  updateJson(FILES.questions, list);

  res.json({
    success: true,
    question: list[index]
  });
});

app.delete("/api/admin/questions/:id", requireAdmin, (req, res) => {
  const list = questions();

  const updated = list.filter(
    q => q.id !== req.params.id
  );

  if (updated.length === list.length) {
    return res.status(404).json({
      error: "Задание не найдено."
    });
  }

  updateJson(FILES.questions, updated);

  res.json({ success: true });
});

// ==================================================
// PDF IMPORT
// ==================================================

app.post(
  "/api/admin/import/pdf",
  requireAdmin,
  upload.single("pdf"),
  async (req, res) => {
    if (!req.file) {
      return res.status(400).json({
        error: "Загрузи PDF-файл."
      });
    }

    try {
      const parsed = await pdfParse(req.file.buffer);
      const extractedText = String(parsed.text || "").trim();

      if (!extractedText) {
        return res.status(400).json({
          error: "Не удалось извлечь текст. Возможно, PDF является сканом."
        });
      }

      res.json({
        success: true,
        pages: parsed.numpages,
        text: extractedText,
        message: "Текст извлечён. Проверь вопросы и ответы перед импортом."
      });
    } catch (error) {
      console.error("PDF parsing error:", error);

      res.status(400).json({
        error: "Не удалось прочитать PDF."
      });
    }
  }
);

app.post(
  "/api/admin/import/confirm",
  requireAdmin,
  (req, res) => {
    const incoming = req.body?.questions;

    if (!Array.isArray(incoming) || incoming.length === 0) {
      return res.status(400).json({
        error: "Нет вопросов для импорта."
      });
    }

    const errors = incoming
      .map((q, i) => ({
        index: i,
        error: validateQuestion(q)
      }))
      .filter(item => item.error);

    if (errors.length) {
      return res.status(400).json({
        error: "Некоторые вопросы заполнены неправильно.",
        details: errors
      });
    }

    const list = questions();

    const imported = incoming.map(
      q => normalizeQuestion(q)
    );

    updateJson(FILES.questions, [
      ...list,
      ...imported
    ]);

    res.json({
      success: true,
      imported: imported.length,
      total: list.length + imported.length
    });
  }
);

// ==================================================
// ADMIN PAGE
// ==================================================

app.get("/admin", (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "admin.html"));
});

// ==================================================
// TELEGRAM BOT
// ==================================================

if (BOT_TOKEN) {
  // Start polling only after handlers are registered and any old webhook is removed.
  // A configured webhook prevents Telegram long polling from receiving updates.
  bot = new TelegramBot(BOT_TOKEN, { polling: false });

  bot.onText(/\/start(?:\s+(.+))?/, async (msg, match) => {
    const payload = String(match?.[1] || "").trim();
    const referralMatch = payload.match(/^ref_(\d+)$/);
    if (referralMatch) {
      const inviterId = referralMatch[1];
      const invite = openTestInvites().find(item =>
        String(item.inviterTelegramId) === inviterId &&
        item.method === "bot_deep_link" &&
        !item.usedAt
      );
      if (!invite || String(msg.from.id) === inviterId) {
        await bot.sendMessage(msg.chat.id, "Эта ссылка приглашения недействительна или уже использована.");
        return;
      }
      await bot.sendMessage(
        msg.chat.id,
        "Чтобы подтвердить приглашение, вступи в канал @law_basicss, затем нажми кнопку проверки. После подтверждения доступ к тестам откроется пригласившему.",
        {
          reply_markup: {
            inline_keyboard: [
              [{ text: "Вступить в канал", url: "https://t.me/" + OPEN_TEST_CHANNEL.replace(/^@/, "") }],
              [{ text: "Я вступил(а), проверить", callback_data: "refcheck:" + inviterId }]
            ]
          }
        }
      );
      return;
    }

    const keyboard = WEBAPP_URL ? {
      inline_keyboard: [[{ text: "Открыть LAW MAP", web_app: { url: WEBAPP_URL } }]]
    } : { inline_keyboard: [] };
    await bot.sendMessage(
      msg.chat.id,
      "Добро пожаловать в LAW MAP!\n\nПлатформа для подготовки к экзамену по юриспруденции.\n\n" +
      (WEBAPP_URL ? "Нажмите кнопку ниже, чтобы открыть платформу." : "Платформа готовится к запуску."),
      { reply_markup: keyboard }
    );
  });

  bot.on("callback_query", async query => {
    const data = String(query.data || "");
    const match = data.match(/^refcheck:(\d+)$/);
    if (!match) return;
    const inviterId = match[1];
    const joinedUserId = String(query.from.id);
    try {
      if (joinedUserId === inviterId) {
        await bot.answerCallbackQuery(query.id, { text: "Нельзя подтвердить собственное приглашение.", show_alert: true });
        return;
      }
      const invites = openTestInvites();
      const invite = invites.find(item =>
        String(item.inviterTelegramId) === inviterId &&
        item.method === "bot_deep_link" &&
        !item.usedAt
      );
      if (!invite) {
        await bot.answerCallbackQuery(query.id, { text: "Приглашение уже использовано или недействительно.", show_alert: true });
        return;
      }
      const member = await bot.getChatMember(OPEN_TEST_CHANNEL, Number(joinedUserId));
      if (!isTelegramMember(member)) {
        await bot.answerCallbackQuery(query.id, { text: "Сначала вступи в канал @law_basicss.", show_alert: true });
        return;
      }
      invite.usedAt = new Date().toISOString();
      invite.joinedTelegramId = joinedUserId;
      saveOpenTestInvites(invites);
      const users = openTestParticipants();
      const inviter = users.find(item => String(item.telegramId) === inviterId);
      if (inviter && !inviter.referralVerified) {
        inviter.referralVerified = true;
        inviter.referralVerifiedAt = invite.usedAt;
        saveOpenTestParticipants(users);
      }
      await bot.answerCallbackQuery(query.id, { text: "Подписка подтверждена! Приглашение засчитано." });
      await bot.sendMessage(query.message.chat.id, "Готово! Приглашение подтверждено. Спасибо!");
    } catch (error) {
      console.error("Referral deep-link verification error:", error.message);
      await bot.answerCallbackQuery(query.id, { text: "Не удалось проверить подписку. Попробуй ещё раз.", show_alert: true });
    }
  });

  bot.on("chat_member", update => {
    telegramDiagnostics.lastChatMemberUpdateAt = new Date().toISOString();
    telegramDiagnostics.lastChatMemberUpdate = {
      chatId: update.chat?.id || null,
      chatUsername: update.chat?.username || null,
      oldStatus: update.old_chat_member?.status || null,
      newStatus: update.new_chat_member?.status || null,
      hasInviteLink: Boolean(update.invite_link?.invite_link)
    };
    try {
      const channelUsername = String(update.chat?.username || "").toLowerCase();
      const expectedChannel = OPEN_TEST_CHANNEL.replace(/^@/, "").toLowerCase();
      const oldMember = update.old_chat_member;
      const newMember = update.new_chat_member;
      const inviteLink = update.invite_link?.invite_link;
      const joinedTelegramId = String(newMember?.user?.id || "");

      console.log("Open-test chat_member diagnostic:", JSON.stringify({
        chatId: update.chat?.id || null,
        chatUsername: channelUsername || null,
        expectedChannel,
        oldStatus: oldMember?.status || null,
        newStatus: newMember?.status || null,
        isJoin: !isTelegramMember(oldMember) && isTelegramMember(newMember),
        hasInviteLink: Boolean(inviteLink),
        joinedUserPresent: Boolean(joinedTelegramId)
      }));

      if (channelUsername !== expectedChannel) {
        console.warn("Open-test referral ignored: unexpected channel username.");
        return;
      }
      if (isTelegramMember(oldMember) || !isTelegramMember(newMember)) {
        console.log("Open-test referral ignored: update is not a new membership.");
        return;
      }
      if (!inviteLink || !joinedTelegramId) {
        console.warn("Open-test referral ignored: Telegram update has no invite link or joining user.");
        return;
      }

      const invites = openTestInvites();
      const invite = invites.find(item => item.inviteLink === inviteLink);
      if (!invite) {
        console.warn("Open-test referral ignored: invite link was not found in persistent invite records.");
        return;
      }
      if (invite.usedAt) {
        console.warn("Open-test referral ignored: invite link was already marked as used.");
        return;
      }

      invite.usedAt = new Date().toISOString();
      invite.joinedTelegramId = joinedTelegramId;
      invite.selfJoin = String(invite.inviterTelegramId) === joinedTelegramId;
      saveOpenTestInvites(invites);

      if (invite.selfJoin) {
        console.warn("Open-test referral ignored: inviter joined using their own link.");
        return;
      }

      const users = openTestParticipants();
      const inviter = users.find(item => String(item.telegramId) === String(invite.inviterTelegramId));
      if (inviter && !inviter.referralVerified) {
        inviter.referralVerified = true;
        inviter.referralVerifiedAt = invite.usedAt;
        saveOpenTestParticipants(users);
        console.log("Open-test referral verified successfully.");
      } else {
        console.warn("Open-test referral matched an invite, but inviter record was not found or was already verified.");
      }
    } catch (error) {
      console.error("Open-test referral update error:", error.message);
    }
  });

  // Join-request updates are more reliable for referral attribution than chat_member updates.
  bot.on("chat_join_request", async request => {
    telegramDiagnostics.lastJoinRequestUpdateAt = new Date().toISOString();
    telegramDiagnostics.lastJoinRequestUpdate = {
      chatId: request.chat?.id || null,
      chatUsername: request.chat?.username || null,
      hasInviteLink: Boolean(request.invite_link?.invite_link),
      joinedUserPresent: Boolean(request.from?.id)
    };
    const chatId = request.chat?.id;
    const joinedTelegramId = String(request.from?.id || "");
    const inviteLink = request.invite_link?.invite_link;
    console.log("Open-test chat_join_request received:", JSON.stringify({
      chatId,
      chatUsername: request.chat?.username || null,
      hasInviteLink: Boolean(inviteLink),
      joinedUserPresent: Boolean(joinedTelegramId)
    }));
    try {
      if (String(request.chat?.username || "").toLowerCase() !== OPEN_TEST_CHANNEL.replace(/^@/, "").toLowerCase()) return;
      if (!inviteLink || !joinedTelegramId) return;
      const invites = openTestInvites();
      const invite = invites.find(item => item.inviteLink === inviteLink && item.joinRequest === true && !item.usedAt);
      if (!invite) return;
      await bot.approveChatJoinRequest(chatId, Number(joinedTelegramId));
      invite.usedAt = new Date().toISOString();
      invite.joinedTelegramId = joinedTelegramId;
      invite.selfJoin = String(invite.inviterTelegramId) === joinedTelegramId;
      saveOpenTestInvites(invites);
      if (invite.selfJoin) return;
      const users = openTestParticipants();
      const inviter = users.find(item => String(item.telegramId) === String(invite.inviterTelegramId));
      if (inviter && !inviter.referralVerified) {
        inviter.referralVerified = true;
        inviter.referralVerifiedAt = invite.usedAt;
        saveOpenTestParticipants(users);
        console.log("Open-test referral verified via approved join request.");
      }
    } catch (error) {
      console.error("Open-test join-request handling error:", error.message);
    }
  });

  bot.on("polling_error", error => {
    telegramDiagnostics.pollingError = error.message;
    telegramDiagnostics.pollingStarted = false;
    console.error(
      "Telegram polling error details:",
      describeTelegramError(error)
    );
  });

  (async () => {
    try {
      const webhookInfo = await bot.getWebHookInfo();
      console.log("Telegram webhook status:", JSON.stringify({
        configured: Boolean(webhookInfo?.url),
        pendingUpdateCount: webhookInfo?.pending_update_count || 0
      }));

      if (webhookInfo?.url) {
        await bot.deleteWebHook({ drop_pending_updates: false });
        console.log("Telegram webhook removed; pending updates preserved.");
      }

      await bot.startPolling({
        params: {
          allowed_updates: ["message", "chat_member", "chat_join_request", "callback_query"]
        }
      });
      telegramDiagnostics.pollingStarted = true;
      telegramDiagnostics.pollingError = null;
      console.log("Telegram long polling started for message and chat_member updates.");
    } catch (error) {
      telegramDiagnostics.pollingError = error.message;
      console.error(
        "Telegram polling startup error details:",
        describeTelegramError(error)
      );
    }
  })();

  console.log("Telegram bot is enabled.");
} else {
  console.log(
    "BOT_TOKEN is not configured. Bot is disabled."
  );
}

// ==================================================
// ERROR HANDLING
// ==================================================

app.use((err, req, res, next) => {
  console.error("Server error:", err);

  if (res.headersSent) {
    return next(err);
  }

  res.status(500).json({
    error: err.message || "Внутренняя ошибка сервера."
  });
});

app.use((req, res) => {
  res.status(404).send("Страница не найдена.");
});

// ==================================================
// START SERVER
// ==================================================

app.listen(PORT, () => {
  console.log(
    `LAW MAP server running on port ${PORT}`
  );

  console.log("Exam schedule:", getSchedule());

  console.log("Data directory:", DATA_DIR);
  console.log("Certificate directory:", CERT_DIR);
});
