
const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;

const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = path.join(__dirname, "data");

const RESULTS_FILE = path.join(DATA_DIR, "results.json");
const QUESTIONS_FILE = path.join(DATA_DIR, "questions.json");

app.use(express.json({ limit: "1mb" }));

// Главное исправление: подключаем публичные файлы сайта
app.use(express.static(PUBLIC_DIR));

// Создаём папку и файлы данных, если их ещё нет
fs.mkdirSync(DATA_DIR, { recursive: true });

function ensureJsonFile(file, initialValue) {
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, JSON.stringify(initialValue, null, 2), "utf8");
  }
}

ensureJsonFile(RESULTS_FILE, []);
ensureJsonFile(QUESTIONS_FILE, []);

function readJson(file, fallback = []) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    console.error(`Ошибка чтения ${path.basename(file)}:`, error.message);
    return fallback;
  }
}

function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
}

// Настройки экзамена
const examConfig = {
  title: "LAW MAP MOCK",
  totalQuestions: 45,
  testQuestions: 35,
  openQuestions: 10,
  durationMinutes: 120,
  language: "ru"
};

// Переменные окружения
const BOT_TOKEN = process.env.BOT_TOKEN || "";
const WEBAPP_URL = process.env.WEBAPP_URL || "";

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const ADMIN_SESSION_SECRET = process.env.ADMIN_SESSION_SECRET || "";

const COOKIE_NAME = "lawmap_admin_session";
const SESSION_DURATION = 8 * 60 * 60 * 1000;

// --------------------------------------------------
// SECURITY
// --------------------------------------------------

function safeEqual(a, b) {
  const first = Buffer.from(String(a));
  const second = Buffer.from(String(b));

  if (first.length !== second.length) return false;

  return crypto.timingSafeEqual(first, second);
}

function sign(value) {
  return crypto
    .createHmac("sha256", ADMIN_SESSION_SECRET)
    .update(value)
    .digest("base64url");
}

function createSession() {
  const payload = {
    role: "admin",
    expires: Date.now() + SESSION_DURATION
  };

  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");

  return `${encoded}.${sign(encoded)}`;
}

function verifySession(token) {
  if (!token || !ADMIN_SESSION_SECRET) return false;

  const parts = token.split(".");
  if (parts.length !== 2) return false;

  const [encoded, signature] = parts;

  if (!safeEqual(signature, sign(encoded))) return false;

  try {
    const payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    );

    return (
      payload.role === "admin" &&
      Number(payload.expires) > Date.now()
    );
  } catch {
    return false;
  }
}

function getCookie(req, name) {
  const cookies = (req.headers.cookie || "").split(";");

  for (const cookie of cookies) {
    const index = cookie.indexOf("=");

    if (index === -1) continue;

    const key = cookie.slice(0, index).trim();
    const value = cookie.slice(index + 1).trim();

    if (key === name) {
      return decodeURIComponent(value);
    }
  }

  return "";
}

function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === "production";

  res.setHeader(
    "Set-Cookie",
    `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Strict; Max-Age=${SESSION_DURATION / 1000}${secure ? "; Secure" : ""}`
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
  const token = getCookie(req, COOKIE_NAME);

  if (!verifySession(token)) {
    return res.status(401).json({
      error: "Требуется авторизация администратора."
    });
  }

  next();
}

// Ограничение попыток входа
const loginAttempts = new Map();

function checkLoginLimit(req, res, next) {
  const ip = req.ip || req.socket.remoteAddress || "unknown";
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
  res.json(examConfig);
});

// --------------------------------------------------
// ADMIN AUTHENTICATION
// --------------------------------------------------

app.post("/api/admin/login", checkLoginLimit, (req, res) => {
  if (!ADMIN_PASSWORD || !ADMIN_SESSION_SECRET) {
    return res.status(503).json({
      error: "Администратор ещё не настроен в Railway Variables."
    });
  }

  const password = req.body?.password;

  if (
    typeof password !== "string" ||
    !safeEqual(password, ADMIN_PASSWORD)
  ) {
    return res.status(401).json({
      error: "Неверный пароль."
    });
  }

  const token = createSession();
  setSessionCookie(res, token);

  res.json({
    success: true,
    message: "Авторизация успешна."
  });
});

app.get("/api/admin/me", (req, res) => {
  const token = getCookie(req, COOKIE_NAME);

  res.json({
    authenticated: verifySession(token)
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
  const questions = readJson(QUESTIONS_FILE, []);
  const results = readJson(RESULTS_FILE, []);

  const completed = results.filter(item =>
    item.status === "completed" || item.completed === true
  );

  res.json({
    questions: questions.length,
    testQuestions: questions.filter(q => q.type === "test").length,
    openQuestions: questions.filter(q => q.type === "open").length,
    participants: new Set(
      results.map(item =>
        item.participantId || item.contact || item.name
      ).filter(Boolean)
    ).size,
    attempts: results.length,
    completed: completed.length
  });
});

// --------------------------------------------------
// QUESTION MANAGEMENT
// --------------------------------------------------

function validateQuestion(body) {
  if (!body || typeof body !== "object") {
    return "Некорректные данные.";
  }

  if (!["test", "open"].includes(body.type)) {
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
      return "Для теста необходимо от 2 до 6 вариантов ответа.";
    }

    if (
      body.options.some(option =>
        typeof option !== "string" ||
        !option.trim() ||
        option.length > 1000
      )
    ) {
      return "Проверь варианты ответов.";
    }

    if (
      !Number.isInteger(body.correctIndex) ||
      body.correctIndex < 0 ||
      body.correctIndex >= body.options.length
    ) {
      return "Укажи правильный вариант ответа.";
    }
  }

  if (body.type === "open") {
    if (
      typeof body.rubric !== "string" ||
      body.rubric.trim().length < 3
    ) {
      return "Добавь критерии проверки открытого задания.";
    }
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
    question.options = body.options.map(option => option.trim());
    question.correctIndex = body.correctIndex;
    question.explanation = String(body.explanation || "").trim();
  } else {
    question.rubric = body.rubric.trim();
    question.expectedAnswer = String(body.expectedAnswer || "").trim();
    question.maxPoints = Math.max(
      1,
      Math.min(100, Number(body.maxPoints) || 1)
    );
  }

  return question;
}

app.get("/api/admin/questions", requireAdmin, (req, res) => {
  res.json(readJson(QUESTIONS_FILE, []));
});

app.post("/api/admin/questions", requireAdmin, (req, res) => {
  const error = validateQuestion(req.body);

  if (error) {
    return res.status(400).json({ error });
  }

  const questions = readJson(QUESTIONS_FILE, []);
  const question = normalizeQuestion(req.body);

  questions.push(question);
  writeJson(QUESTIONS_FILE, questions);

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

  const questions = readJson(QUESTIONS_FILE, []);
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

  writeJson(QUESTIONS_FILE, questions);

  res.json({
    success: true,
    question: questions[index]
  });
});

app.delete("/api/admin/questions/:id", requireAdmin, (req, res) => {
  const questions = readJson(QUESTIONS_FILE, []);
  const updated = questions.filter(q => q.id !== req.params.id);

  if (updated.length === questions.length) {
    return res.status(404).json({
      error: "Задание не найдено."
    });
  }

  writeJson(QUESTIONS_FILE, updated);

  res.json({ success: true });
});

// --------------------------------------------------
// ADMIN PAGE
// --------------------------------------------------

app.get("/admin", (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, "admin.html"));
});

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
// TELEGRAM BOT
// --------------------------------------------------

if (BOT_TOKEN) {
  const bot = new TelegramBot(BOT_TOKEN, { polling: true });

  bot.onText(/\/start/, (msg) => {
    const keyboard = WEBAPP_URL
      ? {
          inline_keyboard: [[
            {
              text: "Открыть LAW MAP MOCK",
              web_app: { url: WEBAPP_URL }
            }
          ]]
        }
      : { inline_keyboard: [] };

    bot.sendMessage(
      msg.chat.id,
      "Добро пожаловать в LAW MAP MOCK!\n\n" +
      "Law Basics — платформа для подготовки к Национальному сертификату по юриспруденции.\n\n" +
      (
        WEBAPP_URL
          ? "Нажмите кнопку ниже, чтобы открыть экзаменационную платформу."
          : "Платформа готовится к запуску."
      ),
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
// START SERVER
// --------------------------------------------------

app.listen(PORT, () => {
  console.log(`LAW MAP MOCK server running on port ${PORT}`);
});
