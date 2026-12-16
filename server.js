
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
const DATA_DIR = path.join(__dirname, "data");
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

function ensureFile(file, value) {
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, JSON.stringify(value, null, 2));
  }
}

Object.values(FILES).forEach(file => ensureFile(file, []));

function readJson(file, fallback = []) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    console.error("JSON read error:", error.message);
    return fallback;
  }
}

function writeJson(file, data) {
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(temp, file);
}

function backupFile(file) {
  if (!fs.existsSync(file)) return;
  const backup = `${file}.${Date.now()}.bak`;
  fs.copyFileSync(file, backup);
}

function updateJson(file, data) {
  backupFile(file);
  writeJson(file, data);
}

// --------------------------------------------------
// CONFIGURATION
// --------------------------------------------------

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
// GENERAL HELPERS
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
    return res.status(401).json({
      error: "Требуется вход администратора."
    });
  }

  next();
}

function getSchedule() {
  const now = Date.now();

  const registrationStart =
    new Date(CONFIG.registrationStart).getTime();

  const registrationDeadline =
    new Date(CONFIG.registrationDeadline).getTime();

  const examStart =
    new Date(CONFIG.examStart).getTime();

  const examEnd =
    examStart + CONFIG.durationMinutes * 60 * 1000;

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

function publicQuestion(question) {
  return {
    id: question.id,
    type: question.type,
    text: question.text,
    options: question.type === "test" ? question.options : undefined
  };
}

// --------------------------------------------------
// TELEGRAM AUTHENTICATION
// --------------------------------------------------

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

    if (!user.id) return null;

    return user;
  } catch {
    return null;
  }
}

function requireParticipant(req, res, next) {
  const initData = req.headers["x-telegram-init-data"];
  const user = verifyTelegramInitData(initData);

  if (!user) {
    return res.status(401).json({
      error: "Не удалось подтвердить Telegram-профиль. Откройте приложение через бота."
    });
  }

  req.telegramUser = user;
  next();
}

function findParticipant(userId) {
  return readJson(FILES.participants, [])
    .find(p => String(p.telegramId) === String(userId));
}

// --------------------------------------------------
// PARTICIPANT RECOVERY
// --------------------------------------------------

app.get("/api/participant/me", requireParticipant, (req, res) => {
  const participant = findParticipant(req.telegramUser.id);

  if (!participant) {
    return res.json({
      registered: false
    });
  }

  res.json({
    registered: true,
    participant: {
      name: participant.name,
      status: participant.status,
      registeredAt: participant.registeredAt,
      completedAt: participant.completedAt || null,
      certificateSerial: participant.certificateSerial || null
    }
  });
});

// --------------------------------------------------
// QUESTION HELPERS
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
    q.maxPoints = Math.max(
      1,
      Math.min(100, Number(body.maxPoints) || 1)
    );
  }

  return q;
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
  if (participant.examQuestionIds) return;

  const questions = readJson(FILES.questions, []);

  const tests = shuffle(
    questions.filter(q => q.type === "test")
  );

  const opens = shuffle(
    questions.filter(q => q.type === "open")
  );

  if (tests.length < CONFIG.testQuestions ||
      opens.length < CONFIG.openQuestions) {
    throw new Error(
      `Недостаточно вопросов. Нужно ${CONFIG.testQuestions} тестовых и ${CONFIG.openQuestions} открытых.`
    );
  }

  participant.examQuestionIds = [
    ...tests.slice(0, CONFIG.testQuestions),
    ...opens.slice(0, CONFIG.openQuestions)
  ].map(q => q.id);

  participant.answers = {};
  participant.examStartedAt = new Date().toISOString();
}

// --------------------------------------------------
// CERTIFICATES
// --------------------------------------------------

async function generateCertificate(participant) {
  const serial = participant.certificateSerial;
  const file = path.join(CERT_DIR, `${serial}.pdf`);

  if (fs.existsSync(file)) return file;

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
      .text("LAW MAP MOCK", 0, 85, { align: "center" });

    doc.fillColor("#C49B51")
      .fontSize(34)
      .text("CERTIFICATE", 0, 145, { align: "center" });

    doc.fillColor("#555555")
      .font("Helvetica")
      .fontSize(13)
      .text("OF COMPLETION", 0, 190, { align: "center" });

    doc.fillColor("#222222")
      .fontSize(14)
      .text("This certificate is proudly presented to", 0, 240, {
        align: "center"
      });

    doc.fillColor("#101B33")
      .font("Helvetica-Bold")
      .fontSize(27)
      .text(participant.name || "Participant", 70, 275, {
        width: width - 140,
        align: "center"
      });

    doc.fillColor("#444444")
      .font("Helvetica")
      .fontSize(13)
      .text(
        "for successfully completing the LAW MAP MOCK examination.",
        70,
        325,
        { width: width - 140, align: "center" }
      );

    doc.fillColor("#101B33")
      .fontSize(10)
      .text(`Certificate ID: ${serial}`, 70, 390);

    doc.text(
      `Date: ${new Date().toLocaleDateString("en-GB", {
        timeZone: "Asia/Tashkent"
      })}`,
      70,
      410
    );

    doc.image(qr, width - 145, 375, {
      width: 75,
      height: 75
    });

    doc.fillColor("#777777")
      .fontSize(8)
      .text(
        "Scan QR code to verify this certificate",
        width - 190,
        455,
        { width: 165, align: "center" }
      );

    doc.end();

    stream.on("finish", () => resolve(file));
    stream.on("error", reject);
  });
}

// --------------------------------------------------
// PUBLIC API
// --------------------------------------------------

app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    project: "LAW MAP MOCK"
  });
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
  res.json(getSchedule());
});

// --------------------------------------------------
// REGISTRATION
// --------------------------------------------------

app.post("/api/register", requireParticipant, (req, res) => {
  const schedule = getSchedule();

  const telegramId = String(req.telegramUser.id);
  const participants = readJson(FILES.participants, []);

  const existing = participants.find(
    p => String(p.telegramId) === telegramId
  );

  // Повторный запрос не создаёт второго участника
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
    return res.status(400).json({
      error: "Укажи корректное ФИО."
    });
  }

  if (contact.length > 120) {
    return res.status(400).json({
      error: "Слишком длинный контакт."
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
    examQuestionIds: null,
    certificateSerial: null
  };

  participants.push(participant);
  updateJson(FILES.participants, participants);

  res.status(201).json({
    success: true,
    participant: {
      name: participant.name,
      status: participant.status
    }
  });
});

// --------------------------------------------------
// PARTICIPANT EXAM
// --------------------------------------------------

app.get("/api/exam/questions", requireParticipant, (req, res) => {
  const schedule = getSchedule();

  if (schedule.status !== "running") {
    return res.status(403).json({
      error: "Экзамен ещё не начался или уже завершён.",
      schedule
    });
  }

  const participants = readJson(FILES.participants, []);

  const participant = participants.find(
    p => String(p.telegramId) === String(req.telegramUser.id)
  );

  if (!participant) {
    return res.status(403).json({
      error: "Сначала пройди регистрацию."
    });
  }

  if (participant.status === "completed") {
    return res.status(403).json({
      error: "Экзамен уже завершён."
    });
  }

  try {
    createExamForParticipant(participant);

    participant.status = "in_progress";
    updateJson(FILES.participants, participants);
  } catch (error) {
    return res.status(500).json({
      error: error.message
    });
  }

  const allQuestions = readJson(FILES.questions, []);

  const selected = participant.examQuestionIds
    .map(id => allQuestions.find(q => q.id === id))
    .filter(Boolean)
    .map(publicQuestion);

  const endTime =
    new Date(CONFIG.examStart).getTime() +
    CONFIG.durationMinutes * 60 * 1000;

  res.json({
    questions: selected,
    answers: participant.answers || {},
    serverTime: new Date().toISOString(),
    endTime: new Date(endTime).toISOString()
  });
});

app.post("/api/exam/answer", requireParticipant, (req, res) => {
  const schedule = getSchedule();

  if (schedule.status !== "running") {
    return res.status(403).json({
      error: "Время экзамена истекло."
    });
  }

  const participants = readJson(FILES.participants, []);

  const participant = participants.find(
    p => String(p.telegramId) === String(req.telegramUser.id)
  );

  if (!participant || participant.status === "completed") {
    return res.status(403).json({
      error: "Попытка недоступна."
    });
  }

  const { questionId, answer } = req.body || {};

  if (!participant.examQuestionIds?.includes(questionId)) {
    return res.status(400).json({
      error: "Неизвестный вопрос."
    });
  }

  if (typeof answer !== "string" && typeof answer !== "number") {
    return res.status(400).json({
      error: "Некорректный ответ."
    });
  }

  participant.answers = participant.answers || {};
  participant.answers[questionId] = answer;

  updateJson(FILES.participants, participants);

  res.json({ success: true });
});

app.post("/api/exam/finish", requireParticipant, async (req, res) => {
  const schedule = getSchedule();

  if (schedule.status !== "running" &&
      schedule.status !== "finished") {
    return res.status(403).json({
      error: "Экзамен сейчас недоступен."
    });
  }

  const participants = readJson(FILES.participants, []);

  const participant = participants.find(
    p => String(p.telegramId) === String(req.telegramUser.id)
  );

  if (!participant) {
    return res.status(404).json({
      error: "Участник не найден."
    });
  }

  if (participant.status !== "completed") {
    participant.status = "completed";
    participant.completedAt = new Date().toISOString();

    if (!participant.certificateSerial) {
      participant.certificateSerial =
        `LMM-2026-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
    }

    updateJson(FILES.participants, participants);

    const results = readJson(FILES.results, []);

    if (!results.some(r => r.participantId === participant.id)) {
      results.push({
        participantId: participant.id,
        telegramId: participant.telegramId,
        name: participant.name,
        answers: participant.answers || {},
        status: "completed",
        completedAt: participant.completedAt,
        certificateSerial: participant.certificateSerial
      });

      updateJson(FILES.results, results);
    }
  }

  try {
    const certificate = await generateCertificate(participant);

    if (bot) {
      await bot.sendDocument(
        participant.telegramId,
        certificate,
        { caption: "Твой сертификат LAW MAP MOCK." }
      ).catch(error => {
        console.error(
          "Certificate Telegram delivery error:",
          error.message
        );
      });
    }

    res.json({
      success: true,
      certificateSerial: participant.certificateSerial,
      certificateUrl:
        `/api/certificate/download/${participant.certificateSerial}`
    });
  } catch (error) {
    console.error("Certificate error:", error);

    res.status(500).json({
      error: "Экзамен завершён, но при создании сертификата произошла ошибка."
    });
  }
});

// --------------------------------------------------
// CERTIFICATE DOWNLOAD AND VERIFICATION
// --------------------------------------------------

app.get(
  "/api/certificate/download/:serial",
  requireParticipant,
  (req, res) => {
    const participant = findParticipant(req.telegramUser.id);

    if (!participant ||
        participant.status !== "completed" ||
        participant.certificateSerial !== req.params.serial) {
      return res.status(403).json({
        error: "Сертификат недоступен."
      });
    }

    const file = path.join(CERT_DIR, `${req.params.serial}.pdf`);

    if (!fs.existsSync(file)) {
      return res.status(404).json({
        error: "Файл сертификата не найден."
      });
    }

    res.download(file);
  }
);

app.get("/api/certificate/verify/:serial", (req, res) => {
  const participant = readJson(FILES.participants, []).find(
    p =>
      p.certificateSerial === req.params.serial &&
      p.status === "completed"
  );

  if (!participant) {
    return res.status(404).json({
      valid: false,
      message: "Сертификат не найден."
    });
  }

  res.json({
    valid: true,
    project: CONFIG.title,
    participant: participant.name,
    serial: participant.certificateSerial,
    completedAt: participant.completedAt
  });
});

// --------------------------------------------------
// ADMIN AUTHENTICATION
// --------------------------------------------------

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

  if (typeof req.body?.password !== "string" ||
      !safeEqual(req.body.password, ADMIN_PASSWORD)) {
    return res.status(401).json({
      error: "Неверный пароль."
    });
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
// ADMIN DASHBOARD
// --------------------------------------------------

app.get("/api/admin/stats", requireAdmin, (req, res) => {
  const questions = readJson(FILES.questions, []);
  const results = readJson(FILES.results, []);
  const participants = readJson(FILES.participants, []);

  res.json({
    questions: questions.length,
    testQuestions: questions.filter(q => q.type === "test").length,
    openQuestions: questions.filter(q => q.type === "open").length,
    participants: participants.length,
    attempts: results.length,
    completed: participants.filter(
      p => p.status === "completed"
    ).length,
    schedule: getSchedule()
  });
});

app.get("/api/admin/participants", requireAdmin, (req, res) => {
  const participants = readJson(FILES.participants, []);

  res.json(participants.map(p => ({
    id: p.id,
    name: p.name,
    contact: p.contact,
    registeredAt: p.registeredAt,
    status: p.status,
    completedAt: p.completedAt,
    certificateSerial: p.certificateSerial
  })));
});

app.get("/api/admin/results", requireAdmin, (req, res) => {
  res.json(readJson(FILES.results, []));
});

app.get("/api/admin/exam", requireAdmin, (req, res) => {
  res.json({
    config: CONFIG,
    schedule: getSchedule()
  });
});

// --------------------------------------------------
// ADMIN QUESTION MANAGEMENT
// --------------------------------------------------

app.get("/api/admin/questions", requireAdmin, (req, res) => {
  res.json(readJson(FILES.questions, []));
});

app.post("/api/admin/questions", requireAdmin, (req, res) => {
  const error = validateQuestion(req.body);

  if (error) {
    return res.status(400).json({ error });
  }

  const questions = readJson(FILES.questions, []);
  const question = normalizeQuestion(req.body);

  questions.push(question);
  updateJson(FILES.questions, questions);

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

  const questions = readJson(FILES.questions, []);
  const index = questions.findIndex(q => q.id === req.params.id);

  if (index === -1) {
    return res.status(404).json({
      error: "Задание не найдено."
    });
  }

  questions[index] = normalizeQuestion(
    req.body,
    questions[index]
  );

  updateJson(FILES.questions, questions);

  res.json({
    success: true,
    question: questions[index]
  });
});

app.delete("/api/admin/questions/:id", requireAdmin, (req, res) => {
  const questions = readJson(FILES.questions, []);

  const updated = questions.filter(
    q => q.id !== req.params.id
  );

  if (updated.length === questions.length) {
    return res.status(404).json({
      error: "Задание не найдено."
    });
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

app.post("/api/admin/import/confirm", requireAdmin, (req, res) => {
  const incoming = req.body?.questions;

  if (!Array.isArray(incoming) || incoming.length === 0) {
    return res.status(400).json({
      error: "Нет вопросов для импорта."
    });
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

  const questions = readJson(FILES.questions, []);
  const imported = incoming.map(q => normalizeQuestion(q));

  updateJson(FILES.questions, [...questions, ...imported]);

  res.json({
    success: true,
    imported: imported.length,
    total: questions.length + imported.length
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

let bot = null;

if (BOT_TOKEN) {
  bot = new TelegramBot(BOT_TOKEN, {
    polling: true
  });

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

  res.status(500).json({
    error: "Внутренняя ошибка сервера."
  });
});

// --------------------------------------------------
// START SERVER
// --------------------------------------------------

app.listen(PORT, () => {
  console.log(`LAW MAP MOCK server running on port ${PORT}`);
  console.log("Exam schedule:", getSchedule());
});
