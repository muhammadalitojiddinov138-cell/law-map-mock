
const express = require("express");
const TelegramBot = require("node-telegram-bot-api");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const DATA_DIR = path.join(__dirname, "data");
const RESULTS_FILE = path.join(DATA_DIR, "results.json");

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

if (!fs.existsSync(RESULTS_FILE)) {
  fs.writeFileSync(RESULTS_FILE, "[]", "utf8");
}

const WEBAPP_URL = process.env.WEBAPP_URL || "";
const BOT_TOKEN = process.env.BOT_TOKEN || "";

const examConfig = {
  title: "LAW MAP MOCK",
  totalQuestions: 45,
  testQuestions: 35,
  openQuestions: 10,
  durationMinutes: 120,
  language: "ru"
};

// Проверка работы сервера
app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    project: "LAW MAP MOCK"
  });
});

// Конфигурация экзамена
app.get("/api/config", (req, res) => {
  res.json(examConfig);
});

// Главная страница
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// Telegram Bot
let bot = null;

if (BOT_TOKEN) {
  bot = new TelegramBot(BOT_TOKEN, { polling: true });

  bot.onText(/\/start/, (msg) => {
    const chatId = msg.chat.id;

    const keyboard = WEBAPP_URL
      ? {
          inline_keyboard: [[
            {
              text: "Открыть LAW MAP MOCK",
              web_app: { url: WEBAPP_URL }
            }
          ]]
        }
      : {
          inline_keyboard: []
        };

    bot.sendMessage(
      chatId,
      "Добро пожаловать в LAW MAP MOCK!\n\n" +
      "Law Basics — платформа для подготовки к Национальному сертификату по юриспруденции.\n\n" +
      (WEBAPP_URL
        ? "Нажмите кнопку ниже, чтобы открыть экзаменационную платформу."
        : "Платформа готовится к запуску. Скоро здесь появится кнопка экзамена."),
      {
        reply_markup: keyboard
      }
    );
  });

  bot.on("polling_error", (error) => {
    console.error("Telegram polling error:", error.message);
  });

  console.log("Telegram bot is enabled.");
} else {
  console.log("BOT_TOKEN is not configured. Bot is disabled.");
}

app.listen(PORT, () => {
  console.log(`LAW MAP MOCK server running on port ${PORT}`);
});
