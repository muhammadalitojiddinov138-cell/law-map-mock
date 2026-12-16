
const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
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

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(CERT_DIR, { recursive: true });

app.use(express.json({ limit: "5mb" }));
app.use(express.static(PUBLIC_DIR));

let bot = null;

const CONFIG = {
  title: "LAW MAP MOCK",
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
    cb(
      null,
      file.mimetype === "application/pdf" ||
      file.originalname.toLowerCase().endsWith(".pdf")
    );
  }
});

// --------------------------------------------------
// JSON STORAGE
// --------------------------------------------------

function ensureFile(file, value = []) {
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
  }
}

Object.values(FILES).forEach(file => ensureFile(file));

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
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(temp, file);
}

function updateJson(file, data) {
  backupFile(file);
  writeJson(file, data);
}

function participants() {
  return readJson(FILES.participants, []);
}

function results() {
  return readJson(FILES.results, []);
}

function questions() {
  return readJson(FILES.questions, []);
}

function findParticipant(userId) {
  return participants().find(
    p => String(p.telegramId) === String(userId)
  );
}

function findParticipantById(id) {
  return participants().find(p => String(p.id) === String(id));
}

function updateParticipant(updated) {
  const list = participants();
  const index = list.findIndex(p => p.id === updated.id);
  if (index < 0) throw new Error("Участник не найден.");
  list[index] = updated;
  updateJson(FILES.participants, list);
  return updated;
}

// --------------------------------------------------
// AUTHENTICATION
// --------------------------------------------------

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function sign(value) {
  return crypto.createHmac("sha256", ADMIN_SESSION_SECRET)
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
    return res.status(401).json({ error: "Требуется вход администратора." });
  }
  next();
}

function verifyTelegramInitData(initData) {
  if (!BOT_TOKEN || !initData) return null;

  try {
    const params = new URLSearchParams(initData);
    const hash = params.get("hash");
    if (!hash) return null;

    params.delete("hash");

    const authDate = Number(params.get("auth_date"));
    if (!authDate ||
        Math.abs(Date.now() / 1000 - authDate) > 86400) {
      return null;
    }

    const dataCheckString = [...params.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => `${key}=${value}`)
      .join("\n");

    const secret = crypto.createHmac("sha256", "WebAppData")
      .update(BOT_TOKEN)
      .digest();

    const calculated = crypto.createHmac("sha256", secret)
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

// --------------------------------------------------
// SCHEDULE
// --------------------------------------------------

function getSchedule() {
  const now = Date.now();
  const registrationStart = new Date(CONFIG.registrationStart).getTime();
  const registrationDeadline = new Date(CONFIG.registrationDeadline).getTime();
  const examStart = new Date(CONFIG.examStart).getTime();
  const examEnd = examStart + CONFIG.durationMinutes * 60000;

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

// --------------------------------------------------
// QUESTIONS AND EXAM
// --------------------------------------------------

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
  if (participant.examQuestionIds?.length) return;

  const all = questions();
  const tests = shuffle(all.filter(q => q.type === "test"));
  const opens = shuffle(all.filter(q => q.type === "open"));

  if (tests.length < CONFIG.testQuestions ||
      opens.length < CONFIG.openQuestions) {
    throw new Error(
      `В базе недостаточно заданий. Нужно ${CONFIG.testQuestions} тестовых и ${CONFIG.openQuestions} открытых.`
    );
  }

  participant.examQuestionIds = [
    ...tests.slice(0, CONFIG.testQuestions),
    ...opens.slice(0, CONFIG.openQuestions)
  ].map(q => q.id);

  participant.answers = participant.answers || {};
  participant.examStartedAt = new Date().toISOString();
}

function syncResult(participant) {
  const list = results();
  let record = list.find(r => r.participantId === participant.id);

  if (!record) {
    record = {
      participantId: participant.id,
      telegramId: participant.telegramId,
      name: participant.name
    };
    list.push(record);
  }

  Object.assign(record, {
    telegramId: participant.telegramId,
    name: participant.name,
    answers: participant.answers || {},
    examQuestionIds: participant.examQuestionIds || [],
    status: participant.status,
    completedAt: participant.completedAt || null,
    certificateSerial: participant.certificateSerial || null,
    openScores: participant.openScores || {},
    published: Boolean(participant.published),
    finalScore: participant.finalScore ?? null,
    grade: participant.grade || null
  });

  updateJson(FILES.results, list);
  return record;
}

// --------------------------------------------------
// PROVISIONAL RASCH SCORING
// --------------------------------------------------

function gradeForScore(score) {
  if (score >= 90) return "A+";
  if (score >= 80) return "A";
  if (score >= 70) return "B+";
  if (score >= 60) return "B";
  if (score >= 50) return "C+";
  if (score >= 40) return "C";
  return "D";
}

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

  const attempts = completedParticipants.filter(
    p => p.status === "completed"
  );

  if (!attempts.length) {
    throw new Error("Нет завершённых попыток для расчёта.");
  }

  const itemDifficulties = {};

  for (const question of testQuestions) {
    let correct = 0;
    let total = 0;

    for (const participant of attempts) {
      const ids = participant.examQuestionIds || [];
      if (!ids.includes(question.id)) continue;

      total++;
      const answer = participant.answers?.[question.id];

      if (String(answer) === String(question.correctIndex)) {
        correct++;
      }
    }

    // Сглаживание Jeffreys Beta(0.5, 0.5)
    const p = (correct + 0.5) / (total + 1);
    const clamped = Math.max(0.05, Math.min(0.95, p));

    itemDifficulties[question.id] = {
      difficulty: -Math.log(clamped / (1 - clamped)),
      correct,
      total
    };
  }

  const previews = [];

  for (const participant of attempts) {
    const assigned = (participant.examQuestionIds || [])
      .map(id => bank.find(q => q.id === id))
      .filter(q => q && q.type === "test");

    let theta = 0;
    let bestLogPosterior = -Infinity;

    // MAP estimate, N(0,1) prior, grid search.
    for (let candidate = -4; candidate <= 4.0001; candidate += 0.02) {
      let logPosterior = -(candidate * candidate) / 2;

      for (const q of assigned) {
        const answer = participant.answers?.[q.id];
        const isCorrect = String(answer) === String(q.correctIndex);
        const b = itemDifficulties[q.id]?.difficulty || 0;
        const probability = Math.max(
          0.000001,
          Math.min(0.999999, logistic(candidate - b))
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

    let expected = 0;

    for (const q of assigned) {
      const b = itemDifficulties[q.id]?.difficulty || 0;
      expected += logistic(theta - b);
    }

    const testScore = assigned.length
      ? (expected / assigned.length) * 90
      : 0;

    let openScore = 0;
    const openQuestions = bank.filter(q => q.type === "open");
    const openIds = (participant.examQuestionIds || [])
      .filter(id => openQuestions.some(q => q.id === id));

    for (const id of openIds) {
      const q = openQuestions.find(item => item.id === id);
      const raw = Number(participant.openScores?.[id] ?? 0);
      const max = Number(q?.maxPoints || 1);
      openScore += Math.max(0, Math.min(max, raw)) / max;
    }

    const normalizedOpen = openIds.length
      ? (openScore / openIds.length) * 10
      : 0;

    const total = Math.max(
      0,
      Math.min(100, testScore + normalizedOpen)
    );

    previews.push({
      participantId: participant.id,
      name: participant.name,
      testScore: Number(testScore.toFixed(2)),
      openScore: Number(normalizedOpen.toFixed(2)),
      totalScore: Number(total.toFixed(2)),
      grade: gradeForScore(total),
      theta: Number(theta.toFixed(2)),
      reviewedOpenAnswers: openIds.filter(
        id => participant.openScores &&
          Object.prototype.hasOwnProperty.call(participant.openScores, id)
      ).length,
      totalOpenAnswers: openIds.length
    });
  }

  return {
    method: "Provisional regularized Rasch MAP",
    note: "Предварительная оценка: выборка мала для полноценной стандартизированной калибровки.",
    attempts: attempts.length,
    itemDifficulties,
    previews
  };
}

// --------------------------------------------------
// CERTIFICATES
// --------------------------------------------------

async function generateCertificate(participant) {
  if (!participant.published || participant.finalScore === null ||
      participant.finalScore === undefined) {
    throw new Error("Результаты ещё не опубликованы.");
  }

  if (!participant.certificateSerial) {
    participant.certificateSerial =
      `LMM-2026-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
  }

  const serial = participant.certificateSerial;
  const file = path.join(CERT_DIR, `${serial}.pdf`);

  if (fs.existsSync(file)) fs.unlinkSync(file);

  const verifyUrl =
    `${WEBAPP_URL.replace(/\/$/, "")}/api/certificate/verify/${serial}`;

  const qr = await QRCode.toDataURL(verifyUrl);

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      layout: "landscape",
      margins: { top: 55, bottom: 55, left: 65, right: 65 }
    });

    const stream = fs.createWriteStream(file);
    doc.pipe(stream);

    const width = doc.page.width;
    const height = doc.page.height;

    doc.rect(22, 22, width - 44, height - 44)
      .lineWidth(3)
      .stroke("#C49B51");

    doc.rect(31, 31, width - 62, height - 62)
      .lineWidth(0.8)
      .stroke("#C49B51");

    doc.fillColor("#101B33")
      .font("Helvetica-Bold")
      .fontSize(30)
      .text("LAW MAP MOCK", 0, 75, { align: "center" });

    doc.fillColor("#C49B51")
      .fontSize(34)
      .text("CERTIFICATE", 0, 125, { align: "center" });

    doc.fillColor("#555555")
      .font("Helvetica")
      .fontSize(13)
      .text("OF COMPLETION", 0, 165, { align: "center" });

    doc.fillColor("#222222")
      .fontSize(14)
      .text("This certificate is presented to", 0, 205, {
        align: "center"
      });

    doc.fillColor("#101B33")
      .font("Helvetica-Bold")
      .fontSize(25)
      .text(participant.name || "Participant", 65, 240, {
        width: width - 130,
        align: "center"
      });

    doc.fillColor("#444444")
      .font("Helvetica")
      .fontSize(13)
      .text("for completing the LAW MAP MOCK examination.", 65, 285, {
        width: width - 130,
        align: "center"
      });

    doc.fillColor("#101B33")
      .font("Helvetica-Bold")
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

    doc.font("Helvetica")
      .fontSize(10)
      .text(`Certificate ID: ${serial}`, 65, 420);

    doc.text(
      `Date: ${new Date().toLocaleDateString("en-GB", {
        timeZone: "Asia/Tashkent"
      })}`,
      65,
      438
    );

    doc.image(qr, width - 145, 400, { width: 75, height: 75 });

    doc.fontSize(8)
      .fillColor("#777777")
      .text("Scan QR code to verify", width - 190, 480, {
        width: 165,
        align: "center"
      });

    doc.end();

    stream.on("finish", () => resolve(file));
    stream.on("error", reject);
  });
}

// --------------------------------------------------
// PUBLIC GENERAL API
// --------------------------------------------------

app.get("/api/health", (req, res) => {
  res.json({ status: "ok", project: CONFIG.title });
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

app.get("/api/exam/state", (req, res) => res.json(getSchedule()));
app.get("/api/registration/status", (req, res) => res.json(getSchedule()));

// --------------------------------------------------
// REGISTRATION AND PARTICIPANT PROFILE
// --------------------------------------------------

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
    return res.status(400).json({ error: "Укажи корректное ФИО." });
  }

  if (contact.length > 120) {
    return res.status(400).json({ error: "Слишком длинный контакт." });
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
    certificateSerial: null,
    openScores: {},
    published: false,
    finalScore: null,
    grade: null
  };

  list.push(participant);
  updateJson(FILES.participants, list);

  res.status(201).json({
    success: true,
    participant: {
      name: participant.name,
      status: participant.status
    }
  });
});

app.get("/api/participant/me", requireParticipant, (req, res) => {
  const participant = findParticipant(req.telegramUser.id);

  if (!participant) return res.json({ registered: false });

  res.json({
    registered: true,
    participant: {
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
    return res.status(404).json({ error: "Результат пока недоступен." });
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
    certificateUrl: `/api/certificate/download/${participant.certificateSerial}`
  });
});

// --------------------------------------------------
// EXAM QUESTIONS AND ANSWERS
// --------------------------------------------------

app.get("/api/exam/questions", requireParticipant, (req, res) => {
  const schedule = getSchedule();

  if (schedule.status !== "running") {
    return res.status(403).json({
      error: "Экзамен ещё не начался или уже завершён.",
      schedule
    });
  }

  const list = participants();
  const participant = list.find(
    p => String(p.telegramId) === String(req.telegramUser.id)
  );

  if (!participant) {
    return res.status(403).json({ error: "Сначала пройди регистрацию." });
  }

  if (participant.status === "completed") {
    return res.status(403).json({ error: "Экзамен уже завершён." });
  }

  try {
    createExamForParticipant(participant);
    participant.status = "in_progress";
    updateJson(FILES.participants, list);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }

  const all = questions();
  const selected = participant.examQuestionIds
    .map(id => all.find(q => q.id === id))
    .filter(Boolean)
    .map(publicQuestion);

  const endTime =
    new Date(CONFIG.examStart).getTime() +
    CONFIG.durationMinutes * 60000;

  res.json({
    questions: selected,
    answers: participant.answers || {},
    serverTime: new Date().toISOString(),
    endTime: new Date(endTime).toISOString()
  });
});

app.post("/api/exam/answer", requireParticipant, (req, res) => {
  if (getSchedule().status !== "running") {
    return res.status(403).json({ error: "Время экзамена истекло." });
  }

  const list = participants();
  const participant = list.find(
    p => String(p.telegramId) === String(req.telegramUser.id)
  );

  if (!participant || participant.status === "completed") {
    return res.status(403).json({ error: "Попытка недоступна." });
  }

  const { questionId, answer } = req.body || {};

  if (!participant.examQuestionIds?.includes(questionId)) {
    return res.status(400).json({ error: "Неизвестный вопрос." });
  }

  if (typeof answer !== "string" && typeof answer !== "number") {
    return res.status(400).json({ error: "Некорректный ответ." });
  }

  participant.answers = participant.answers || {};
  participant.answers[questionId] = answer;

  updateJson(FILES.participants, list);
  res.json({ success: true });
});

// --------------------------------------------------
// FINISH EXAM — NO AUTOMATIC FINAL SCORE OR CERTIFICATE
// --------------------------------------------------

app.post("/api/exam/finish", requireParticipant, (req, res) => {
  const schedule = getSchedule();

  if (schedule.status !== "running" && schedule.status !== "finished") {
    return res.status(403).json({ error: "Экзамен сейчас недоступен." });
  }

  const list = participants();
  const participant = list.find(
    p => String(p.telegramId) === String(req.telegramUser.id)
  );

  if (!participant) {
    return res.status(404).json({ error: "Участник не найден." });
  }

  if (participant.status !== "completed") {
    participant.status = "completed";
    participant.completedAt = new Date().toISOString();
    participant.published = false;
    participant.finalScore = null;
    participant.grade = null;

    if (!participant.examQuestionIds?.length) {
      return res.status(400).json({
        error: "Попытка не найдена. Экзамен не был начат."
      });
    }

    updateJson(FILES.participants, list);
    syncResult(participant);
  }

  res.json({
    success: true,
    completed: true,
    published: false,
    message: "Экзамен завершён. Ожидайте проверки и публикации результатов."
  });
});

// --------------------------------------------------
// CERTIFICATE DOWNLOAD AND VERIFICATION
// --------------------------------------------------

app.get("/api/certificate/download/:serial", requireParticipant, (req, res) => {
  const participant = findParticipant(req.telegramUser.id);

  if (!participant ||
      !participant.published ||
      participant.certificateSerial !== req.params.serial) {
    return res.status(403).json({ error: "Сертификат пока недоступен." });
  }

  const file = path.join(CERT_DIR, `${req.params.serial}.pdf`);

  if (!fs.existsSync(file)) {
    return res.status(404).json({ error: "Файл сертификата не найден." });
  }

  res.download(file);
});

app.get("/api/certificate/verify/:serial", (req, res) => {
  const participant = participants().find(
    p => p.certificateSerial === req.params.serial &&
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
    completedAt: participant.completedAt
  });
});

// --------------------------------------------------
// ADMIN AUTH
// --------------------------------------------------

const loginAttempts = new Map();

function checkLoginLimit(req, res, next) {
  const ip = req.ip || "unknown";
  const now = Date.now();

  let record = loginAttempts.get(ip);

  if (!record || now - record.started > 15 * 60 * 1000) {
    record = { started: now, count: 0 };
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

  if (typeof req.body?.password !== "string" ||
      !safeEqual(req.body.password, ADMIN_PASSWORD)) {
    return res.status(401).json({ error: "Неверный пароль." });
  }

  setSessionCookie(res, createSession());
  res.json({ success: true });
});

app.get("/api/admin/me", (req, res) => {
  res.json({
    authenticated: verifySession(getCookie(req, COOKIE_NAME))
  });
});

app.post("/api/admin/logout", (req, res) => {
  clearSessionCookie(res);
  res.json({ success: true });
});

// --------------------------------------------------
// ADMIN DASHBOARD AND DATA
// --------------------------------------------------

app.get("/api/admin/stats", requireAdmin, (req, res) => {
  const qs = questions();
  const ps = participants();
  const rs = results();

  res.json({
    questions: qs.length,
    testQuestions: qs.filter(q => q.type === "test").length,
    openQuestions: qs.filter(q => q.type === "open").length,
    participants: ps.length,
    attempts: rs.length,
    completed: ps.filter(p => p.status === "completed").length,
    published: ps.filter(p => p.published).length,
    pendingReview: ps.filter(
      p => p.status === "completed" && !p.published
    ).length,
    schedule: getSchedule()
  });
});

app.get("/api/admin/participants", requireAdmin, (req, res) => {
  res.json(participants().map(p => ({
    id: p.id,
    name: p.name,
    contact: p.contact,
    registeredAt: p.registeredAt,
    status: p.status,
    completedAt: p.completedAt,
    published: Boolean(p.published),
    certificateSerial: p.certificateSerial
  })));
});

app.get("/api/admin/results", requireAdmin, (req, res) => {
  const ps = participants();

  res.json(ps.filter(p => p.status === "completed").map(p => ({
    participantId: p.id,
    name: p.name,
    completedAt: p.completedAt,
    published: Boolean(p.published),
    finalScore: p.published ? p.finalScore : null,
    grade: p.published ? p.grade : null,
    certificateSerial: p.certificateSerial,
    reviewedOpenAnswers: Object.keys(p.openScores || {}).length,
    totalOpenAnswers: (p.examQuestionIds || []).filter(id =>
      questions().some(q => q.id === id && q.type === "open")
    ).length
  })));
});

app.get("/api/admin/exam", requireAdmin, (req, res) => {
  res.json({ config: CONFIG, schedule: getSchedule() });
});

// --------------------------------------------------
// ADMIN RESULT REVIEW
// --------------------------------------------------

app.get(
  "/api/admin/results/:participantId/review",
  requireAdmin,
  (req, res) => {
    const participant = findParticipantById(req.params.participantId);

    if (!participant || participant.status !== "completed") {
      return res.status(404).json({ error: "Завершённая работа не найдена." });
    }

    const bank = questions();

    const assigned = (participant.examQuestionIds || [])
      .map(id => bank.find(q => q.id === id))
      .filter(Boolean);

    const open = assigned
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
      participantId: participant.id,
      name: participant.name,
      status: participant.status,
      completedAt: participant.completedAt,
      published: Boolean(participant.published),
      open,
      tests,
      openScores: participant.openScores || {}
    });
  }
);

app.put(
  "/api/admin/results/:participantId/open-scores",
  requireAdmin,
  (req, res) => {
    const participant = findParticipantById(req.params.participantId);

    if (!participant || participant.status !== "completed") {
      return res.status(404).json({ error: "Работа не найдена." });
    }

    if (participant.published) {
      return res.status(409).json({
        error: "Результат уже опубликован. Изменение оценки запрещено."
      });
    }

    const incoming = req.body?.scores;

    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
      return res.status(400).json({ error: "Переданы некорректные оценки." });
    }

    const bank = questions();
    const openIds = (participant.examQuestionIds || []).filter(id =>
      bank.some(q => q.id === id && q.type === "open")
    );

    const nextScores = { ...(participant.openScores || {}) };

    for (const [id, rawScore] of Object.entries(incoming)) {
      if (!openIds.includes(id)) {
        return res.status(400).json({
          error: `Вопрос ${id} не относится к этой попытке.`
        });
      }

      const question = bank.find(q => q.id === id);
      const max = Number(question.maxPoints || 1);
      const score = Number(rawScore);

      if (!Number.isFinite(score) || score < 0 || score > max) {
        return res.status(400).json({
          error: `Оценка за вопрос должна быть от 0 до ${max}.`
        });
      }

      nextScores[id] = score;
    }

    participant.openScores = nextScores;
    updateParticipant(participant);
    syncResult(participant);

    res.json({
      success: true,
      reviewed: Object.keys(nextScores).length,
      total: openIds.length
    });
  }
);

// --------------------------------------------------
// ADMIN CALCULATION PREVIEW
// --------------------------------------------------

let latestPreview = null;

app.post("/api/admin/results/calculate", requireAdmin, (req, res) => {
  try {
    const completed = participants().filter(
      p => p.status === "completed"
    );

    const bank = questions();

    for (const participant of completed) {
      const openIds = (participant.examQuestionIds || []).filter(id =>
        bank.some(q => q.id === id && q.type === "open")
      );

      const missing = openIds.filter(id =>
        !participant.openScores ||
        !Object.prototype.hasOwnProperty.call(participant.openScores, id)
      );

      if (missing.length) {
        return res.status(409).json({
          error: `Не проверены открытые ответы участника: ${participant.name}`,
          participantId: participant.id,
          missingOpenAnswers: missing.length
        });
      }
    }

    const preview = calculateRaschPreview(completed);

    latestPreview = {
      createdAt: new Date().toISOString(),
      data: preview
    };

    res.json({
      success: true,
      ...preview,
      createdAt: latestPreview.createdAt
    });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// --------------------------------------------------
// ADMIN PUBLISH — EXPLICIT CONFIRMATION REQUIRED
// --------------------------------------------------

app.post("/api/admin/results/publish", requireAdmin, async (req, res) => {
  try {
    if (req.body?.confirm !== true) {
      return res.status(400).json({
        error: "Для публикации требуется явное подтверждение."
      });
    }

    const completed = participants().filter(
      p => p.status === "completed"
    );

    const bank = questions();

    for (const participant of completed) {
      const openIds = (participant.examQuestionIds || []).filter(id =>
        bank.some(q => q.id === id && q.type === "open")
      );

      const missing = openIds.filter(id =>
        !participant.openScores ||
        !Object.prototype.hasOwnProperty.call(participant.openScores, id)
      );

      if (missing.length) {
        return res.status(409).json({
          error: `Сначала проверьте все открытые ответы: ${participant.name}`,
          participantId: participant.id,
          missingOpenAnswers: missing.length
        });
      }
    }

    const preview = calculateRaschPreview(completed);

    for (const row of preview.previews) {
      const participant = findParticipantById(row.participantId);
      if (!participant) continue;

      participant.testScore = row.testScore;
      participant.finalOpenScore = row.openScore;
      participant.finalScore = row.totalScore;
      participant.grade = row.grade;
      participant.published = true;
      participant.publishedAt = new Date().toISOString();

      if (!participant.certificateSerial) {
        participant.certificateSerial =
          `LMM-2026-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
      }

      await generateCertificate(participant);
      updateParticipant(participant);
      syncResult(participant);

      if (bot) {
        const message =
          `Опубликованы результаты LAW MAP MOCK.\n\n` +
          `Участник: ${participant.name}\n` +
          `Итоговый балл: ${participant.finalScore} / 100\n` +
          `Категория: ${participant.grade}`;

        await bot.sendMessage(participant.telegramId, message)
          .catch(error => console.error("Telegram result delivery:", error.message));
      }
    }

    latestPreview = null;

    res.json({
      success: true,
      published: preview.previews.length,
      message: "Результаты опубликованы."
    });
  } catch (error) {
    console.error("Publish error:", error);
    res.status(500).json({ error: error.message });
  }
});

// Admin-only certificate download
app.get("/api/admin/certificate/:serial", requireAdmin, (req, res) => {
  const participant = participants().find(
    p => p.certificateSerial === req.params.serial && p.published
  );

  if (!participant) {
    return res.status(404).json({ error: "Сертификат не найден." });
  }

  const file = path.join(CERT_DIR, `${req.params.serial}.pdf`);

  if (!fs.existsSync(file)) {
    return res.status(404).json({ error: "PDF-файл не найден." });
  }

  res.download(file);
});

// --------------------------------------------------
// ADMIN QUESTION MANAGEMENT
// --------------------------------------------------

function validateQuestion(body) {
  if (!body || !["test", "open"].includes(body.type)) {
    return "Выбери тип задания.";
  }

  if (typeof body.text !== "string" ||
      body.text.trim().length < 5 ||
      body.text.length > 10000) {
    return "Текст задания должен содержать от 5 до 10000 символов.";
  }

  if (body.type === "test") {
    if (!Array.isArray(body.options) ||
        body.options.length < 2 ||
        body.options.length > 6) {
      return "Для теста нужно от 2 до 6 вариантов.";
    }

    if (body.options.some(x => typeof x !== "string" || !x.trim())) {
      return "Проверь варианты ответа.";
    }

    if (!Number.isInteger(body.correctIndex) ||
        body.correctIndex < 0 ||
        body.correctIndex >= body.options.length) {
      return "Укажи правильный ответ.";
    }
  }

  if (body.type === "open" &&
      (typeof body.rubric !== "string" || body.rubric.trim().length < 3)) {
    return "Добавь критерии проверки.";
  }

  return null;
}

function normalizeQuestion(body, existing = {}) {
  const q = {
    id: existing.id || crypto.randomUUID(),
    type: body.type,
    text: body.text.trim(),
    updatedAt: new Date().toISOString()
  };

  if (body.type === "test") {
    q.options = body.options.map(x => x.trim());
    q.correctIndex = body.correctIndex;
    q.explanation = String(body.explanation || "").trim();
  } else {
    q.rubric = body.rubric.trim();
    q.expectedAnswer = String(body.expectedAnswer || "").trim();
    q.maxPoints = Math.max(1, Math.min(100, Number(body.maxPoints) || 1));
  }

  return q;
}

app.get("/api/admin/questions", requireAdmin, (req, res) => {
  res.json(questions());
});

app.post("/api/admin/questions", requireAdmin, (req, res) => {
  const error = validateQuestion(req.body);
  if (error) return res.status(400).json({ error });

  const list = questions();
  const question = normalizeQuestion(req.body);
  list.push(question);
  updateJson(FILES.questions, list);

  res.status(201).json({ success: true, question });
});

app.put("/api/admin/questions/:id", requireAdmin, (req, res) => {
  const error = validateQuestion(req.body);
  if (error) return res.status(400).json({ error });

  const list = questions();
  const index = list.findIndex(q => q.id === req.params.id);

  if (index < 0) {
    return res.status(404).json({ error: "Задание не найдено." });
  }

  list[index] = normalizeQuestion(req.body, list[index]);
  updateJson(FILES.questions, list);

  res.json({ success: true, question: list[index] });
});

app.delete("/api/admin/questions/:id", requireAdmin, (req, res) => {
  const list = questions();
  const updated = list.filter(q => q.id !== req.params.id);

  if (updated.length === list.length) {
    return res.status(404).json({ error: "Задание не найдено." });
  }

  updateJson(FILES.questions, updated);
  res.json({ success: true });
});

// --------------------------------------------------
// PDF IMPORT
// --------------------------------------------------

app.post(
  "/api/admin/import/pdf",
  requireAdmin,
  upload.single("pdf"),
  async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: "Загрузи PDF-файл." });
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
      res.status(400).json({ error: "Не удалось прочитать PDF." });
    }
  }
);

app.post("/api/admin/import/confirm", requireAdmin, (req, res) => {
  const incoming = req.body?.questions;

  if (!Array.isArray(incoming) || incoming.length === 0) {
    return res.status(400).json({ error: "Нет вопросов для импорта." });
  }

  const errors = incoming.map((q, i) => ({
    index: i,
    error: validateQuestion(q)
  })).filter(x => x.error);

  if (errors.length) {
    return res.status(400).json({
      error: "Некоторые вопросы заполнены неправильно.",
      details: errors
    });
  }

  const list = questions();
  const imported = incoming.map(q => normalizeQuestion(q));

  updateJson(FILES.questions, [...list, ...imported]);

  res.json({
    success: true,
    imported: imported.length,
    total: list.length + imported.length
  });
});

// --------------------------------------------------
// ADMIN PAGE
// --------------------------------------------------

app.get("/admin", (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "admin.html"));
});

// --------------------------------------------------
// TELEGRAM BOT
// --------------------------------------------------

if (BOT_TOKEN) {
  bot = new TelegramBot(BOT_TOKEN, { polling: true });

  bot.onText(/\/start/, msg => {
    const keyboard = WEBAPP_URL
      ? {
          inline_keyboard: [[{
            text: "Открыть LAW MAP MOCK",
            web_app: { url: WEBAPP_URL }
          }]]
        }
      : { inline_keyboard: [] };

    bot.sendMessage(
      msg.chat.id,
      "Добро пожаловать в LAW MAP MOCK!\n\n" +
      "Платформа для подготовки к экзамену по юриспруденции.\n\n" +
      (WEBAPP_URL
        ? "Нажмите кнопку ниже, чтобы открыть платформу."
        : "Платформа готовится к запуску."),
      { reply_markup: keyboard }
    );
  });

  bot.on("polling_error", error => {
    console.error("Telegram polling error:", error.message);
  });

  console.log("Telegram bot is enabled.");
} else {
  console.log("BOT_TOKEN is not configured. Bot is disabled.");
}

// --------------------------------------------------
// ERROR HANDLING
// --------------------------------------------------

app.use((req, res) => {
  res.status(404).send("Страница не найдена.");
});

app.use((err, req, res, next) => {
  console.error("Server error:", err);
  res.status(500).json({ error: "Внутренняя ошибка сервера." });
});

// --------------------------------------------------
// START
// --------------------------------------------------

app.listen(PORT, () => {
  console.log(`LAW MAP MOCK server running on port ${PORT}`);
  console.log("Exam schedule:", getSchedule());
});
