
"use strict";

// ================================================
// LAW MAP MOCK — PARTICIPANT APP
// ================================================

const tg = window.Telegram?.WebApp;

if (tg) {
  tg.ready();
  tg.expand();
  tg.setHeaderColor?.("#101b33");
  tg.setBackgroundColor?.("#f5f6fa");
}

const API = {
  config: "/api/config",
  examState: "/api/exam/state",
  registrationStatus: "/api/registration/status",
  register: "/api/register",
  me: "/api/participant/me",
  questions: "/api/exam/questions",
  answer: "/api/exam/answer",
  finish: "/api/exam/finish",
  result: "/api/participant/result"
};

const STORAGE_KEY = "lawMapMockParticipant";

let config = {
  totalQuestions: 45,
  testQuestions: 35,
  openQuestions: 10,
  durationMinutes: 90
};

let participant = null;
let examQuestions = [];
let answers = {};
let currentQuestionIndex = 0;

let examStartedAt = null;
let examDeadline = null;
let timerInterval = null;
let statusInterval = null;
let resultInterval = null;

let isSaving = false;
let isFinishing = false;
let examFinished = false;

const $ = id => document.getElementById(id);

// ================================================
// API
// ================================================

function getTelegramInitData() {
  return tg?.initData || "";
}

async function apiRequest(url, options = {}) {
  const headers = {
    ...(options.body instanceof FormData
      ? {}
      : options.body
        ? { "Content-Type": "application/json" }
        : {}),
    "X-Telegram-Init-Data": getTelegramInitData(),
    ...(options.headers || {})
  };

  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || `Ошибка сервера: ${response.status}`);
  }

  return data;
}

// ================================================
// STORAGE
// ================================================

function saveLocalParticipant() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      participant,
      answers,
      examStartedAt,
      examDeadline
    }));
  } catch (error) {
    console.warn("Не удалось сохранить локальные данные:", error);
  }
}

function restoreLocalParticipant() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");

    if (!saved) return;

    participant = saved.participant || null;
    answers = saved.answers || {};
    examStartedAt = saved.examStartedAt || null;
    examDeadline = saved.examDeadline || null;
  } catch {
    localStorage.removeItem(STORAGE_KEY);
  }
}

// ================================================
// SCREENS
// ================================================

function showScreen(screenId) {
  document.querySelectorAll(".screen").forEach(screen => {
    screen.classList.toggle("active", screen.id === screenId);
  });

  window.scrollTo({ top: 0, behavior: "smooth" });
}

function showMessage(id, message, isError = false) {
  const element = $(id);
  if (!element) return;

  element.textContent = message;
  element.classList.toggle("error-message", isError);
}

// ================================================
// CONFIGURATION
// ================================================

async function loadConfig() {
  try {
    const data = await apiRequest(API.config);

    config = {
      ...config,
      ...data
    };
  } catch (error) {
    console.warn("Используются настройки по умолчанию:", error);
  }
}

// ================================================
// REGISTRATION AND EXAM STATE
// ================================================

async function loadExamState() {
  try {
    return await apiRequest(API.examState);
  } catch {
    return { status: "unknown" };
  }
}

async function loadRegistrationStatus() {
  try {
    return await apiRequest(API.registrationStatus);
  } catch {
    return { open: false };
  }
}

function getStatusText(status) {
  const messages = {
    before_registration: "Регистрация ещё не началась.",
    registration: "Регистрация открыта.",
    waiting: "Регистрация завершена. Ожидайте начала экзамена.",
    running: "Экзамен уже начался.",
    finished: "Экзамен завершён."
  };

  return messages[status] || "Проверяем доступность экзамена...";
}

async function initializeRegistration() {
  const state = await loadExamState();
  const registration = await loadRegistrationStatus();

  if (state.status === "running") {
    $("waiting-status").textContent =
      "Экзамен уже начался. Если вы зарегистрированы, попробуйте продолжить.";

    showScreen("waiting-screen");
    return;
  }

  if (state.status === "finished") {
    // The main exam may be over, but independent open testing remains available.
    $("start-button").disabled = true;
    $("start-button").textContent = "Основной экзамен завершён";
    $("waiting-status").textContent =
      "Основной экзамен завершён. Открытое тестирование доступно ниже.";

    showScreen("home-screen");
    return;
  }

  if (registration.open || state.status === "registration") {
    showScreen("home-screen");
    return;
  }

  $("waiting-status").textContent = getStatusText(state.status);
  showScreen("waiting-screen");
  startStatusPolling();
}

function startStatusPolling() {
  if (statusInterval) clearInterval(statusInterval);

  statusInterval = setInterval(async () => {
    const state = await loadExamState();
    const registration = await loadRegistrationStatus();

    if (participant && state.status === "running") {
      await startExam();
      return;
    }

    if (!participant && (registration.open || state.status === "registration")) {
      clearInterval(statusInterval);
      showScreen("home-screen");
    }

    if (state.status === "finished") {
      $("waiting-status").textContent = getStatusText(state.status);
    }
  }, 10000);
}

// ================================================
// REGISTRATION
// ================================================

$("start-button").addEventListener("click", async () => {
  const state = await loadExamState();
  const registration = await loadRegistrationStatus();

  if (!registration.open && state.status !== "registration") {
    $("waiting-status").textContent = getStatusText(state.status);
    showScreen("waiting-screen");
    return;
  }

  showScreen("registration-screen");
});

$("back-button").addEventListener("click", () => {
  showScreen("home-screen");
});

$("registration-form").addEventListener("submit", async event => {
  event.preventDefault();

  const name = $("participant-name").value.trim();
  const contact = $("participant-contact").value.trim();

  if (!name || !contact) {
    showMessage("registration-message", "Заполните все поля.", true);
    return;
  }

  $("continue-button").disabled = true;
  showMessage("registration-message", "Регистрируем участника...");

  try {
    const data = await apiRequest(API.register, {
      method: "POST",
      body: JSON.stringify({ name, contact })
    });

    participant = data.participant || data;
    answers = participant.answers || {};

    saveLocalParticipant();

    $("waiting-greeting").textContent = `Здравствуйте, ${name}!`;
    $("waiting-status").textContent =
      "Регистрация успешно завершена. Ожидайте начала экзамена.";

    showScreen("waiting-screen");

    const state = await loadExamState();

    if (state.status === "running") {
      await startExam();
    } else {
      startStatusPolling();
    }
  } catch (error) {
    showMessage("registration-message", error.message, true);
  } finally {
    $("continue-button").disabled = false;
  }
});

// ================================================
// PARTICIPANT RESTORATION
// ================================================

async function restoreParticipant() {
  if (!getTelegramInitData()) {
    return false;
  }

  try {
    const data = await apiRequest(API.me);

    if (!data.registered) {
      return false;
    }

    participant = data.participant || data;

    if (participant.status === "completed" || data.status === "completed") {
      await showResult();
      return true;
    }

    if (participant.status === "in_progress" || data.status === "in_progress") {
      const state = await loadExamState();

      if (state.status === "running") {
        await startExam();
      } else {
        $("waiting-greeting").textContent =
          `Здравствуйте, ${participant.name || ""}!`;

        $("waiting-status").textContent =
          "Вы зарегистрированы. Ожидайте начала экзамена.";

        showScreen("waiting-screen");
        startStatusPolling();
      }

      return true;
    }

    $("waiting-greeting").textContent =
      `Здравствуйте, ${participant.name || ""}!`;

    $("waiting-status").textContent =
      "Вы уже зарегистрированы. Ожидайте начала экзамена.";

    showScreen("waiting-screen");
    startStatusPolling();

    return true;
  } catch (error) {
    console.warn("Не удалось восстановить участника:", error);
    return false;
  }
}

// ================================================
// START EXAM
// ================================================

async function startExam() {
  if (examFinished || isFinishing) return;

  try {
    const data = await apiRequest(API.questions);

    examQuestions = data.questions || data;

    if (!Array.isArray(examQuestions) || examQuestions.length === 0) {
      throw new Error("Не удалось загрузить вопросы экзамена.");
    }

    if (data.answers) {
      answers = { ...answers, ...data.answers };
    }

    if (data.participant) {
      participant = data.participant;
    }

    examStartedAt =
      data.startedAt ||
      examStartedAt ||
      new Date().toISOString();

    examDeadline =
      data.deadline ||
      examDeadline ||
      new Date(
        Date.now() + config.durationMinutes * 60 * 1000
      ).toISOString();

    saveLocalParticipant();

    currentQuestionIndex = 0;
    examFinished = false;

    showScreen("exam-screen");
    renderQuestion();
    renderQuestionNavigation();
    startTimer();

    if (statusInterval) {
      clearInterval(statusInterval);
      statusInterval = null;
    }
  } catch (error) {
    alert(error.message);
  }
}

// ================================================
// QUESTION DISPLAY
// ================================================

function getCurrentQuestion() {
  return examQuestions[currentQuestionIndex];
}

function renderQuestion() {
  const question = getCurrentQuestion();
  if (!question) return;

  const number = currentQuestionIndex + 1;
  const isTest = question.type === "test";

  $("question-counter").textContent =
    `Вопрос ${number} из ${examQuestions.length}`;

  $("question-number").textContent = `Вопрос ${number}`;

  $("question-type").textContent =
    isTest ? "Тестовый вопрос" : "Открытый вопрос";

  $("question-text").textContent = question.text || "";

  const percent = Math.round(
    (number / examQuestions.length) * 100
  );

  $("progress-percent").textContent = `${percent}%`;
  $("progress-bar").style.width = `${percent}%`;

  $("answer-options").innerHTML = "";
  $("open-answer-wrap").classList.toggle("hidden", isTest);

  if (isTest) {
    renderTestOptions(question);
  } else {
    renderOpenAnswer(question);
  }

  $("prev-button").disabled = currentQuestionIndex === 0;

  $("next-button").textContent =
    currentQuestionIndex === examQuestions.length - 1
      ? "Последний вопрос"
      : "Следующий вопрос";

  updateNavigationState();
}

function renderTestOptions(question) {
  const container = $("answer-options");
  const savedAnswer = answers[question.id];

  (question.options || []).forEach((option, index) => {
    const label = document.createElement("label");
    label.className = "answer-option";

    const input = document.createElement("input");
    input.type = "radio";
    input.name = `question-${question.id}`;
    input.value = String(index);
    input.checked = String(savedAnswer) === String(index);

    input.addEventListener("change", () => {
      saveAnswer(question.id, String(index));
    });

    const text = document.createElement("span");
    text.textContent = option;

    label.append(input, text);
    container.appendChild(label);
  });
}

function renderOpenAnswer(question) {
  const textarea = $("open-answer");

  textarea.value = answers[question.id] || "";

  textarea.oninput = () => {
    answers[question.id] = textarea.value;
    saveLocalParticipant();
    scheduleAnswerSave(question.id, textarea.value);
    updateNavigationState();
  };
}

// ================================================
// ANSWER SAVING
// ================================================

const saveTimers = {};

function saveAnswer(questionId, value) {
  answers[questionId] = value;

  saveLocalParticipant();
  scheduleAnswerSave(questionId, value);
  updateNavigationState();
}

function scheduleAnswerSave(questionId, value) {
  if (saveTimers[questionId]) {
    clearTimeout(saveTimers[questionId]);
  }

  saveTimers[questionId] = setTimeout(() => {
    sendAnswer(questionId, value);
  }, 500);
}

async function sendAnswer(questionId, value) {
  if (examFinished || isFinishing) return;

  try {
    isSaving = true;
    $("save-status").textContent = "Сохранение ответа...";

    await apiRequest(API.answer, {
      method: "POST",
      body: JSON.stringify({
        questionId,
        answer: value
      })
    });

    $("save-status").textContent = "Ответ сохранён.";
  } catch (error) {
    $("save-status").textContent =
      "Не удалось сохранить ответ. Проверьте интернет.";

    console.error(error);
  } finally {
    isSaving = false;
  }
}

async function saveAllPendingAnswers() {
  const pending = Object.entries(saveTimers);

  for (const [questionId, timer] of pending) {
    clearTimeout(timer);
    delete saveTimers[questionId];
  }

  for (const question of examQuestions) {
    if (!Object.prototype.hasOwnProperty.call(answers, question.id)) {
      continue;
    }

    await sendAnswer(question.id, answers[question.id]);
  }
}

// ================================================
// QUESTION NAVIGATION
// ================================================

$("prev-button").addEventListener("click", () => {
  if (currentQuestionIndex > 0) {
    currentQuestionIndex--;
    renderQuestion();
  }
});

$("next-button").addEventListener("click", () => {
  if (currentQuestionIndex < examQuestions.length - 1) {
    currentQuestionIndex++;
    renderQuestion();
  }
});

function renderQuestionNavigation() {
  const container = $("question-navigation");
  container.innerHTML = "";

  examQuestions.forEach((question, index) => {
    const button = document.createElement("button");

    button.type = "button";
    button.textContent = String(index + 1);
    button.className = "question-nav-item";

    button.addEventListener("click", () => {
      currentQuestionIndex = index;
      renderQuestion();
    });

    container.appendChild(button);
  });

  updateNavigationState();
}

function updateNavigationState() {
  const buttons = $("question-navigation")?.querySelectorAll("button") || [];

  buttons.forEach((button, index) => {
    const question = examQuestions[index];
    const answered = question &&
      Object.prototype.hasOwnProperty.call(answers, question.id) &&
      String(answers[question.id]).trim() !== "";

    button.classList.toggle("answered", Boolean(answered));
    button.classList.toggle("current", index === currentQuestionIndex);
  });
}

// ================================================
// TIMER
// ================================================

function startTimer() {
  if (timerInterval) clearInterval(timerInterval);

  updateTimer();

  timerInterval = setInterval(updateTimer, 1000);
}

function updateTimer() {
  if (!examDeadline) return;

  const remaining = Math.max(
    0,
    new Date(examDeadline).getTime() - Date.now()
  );

  const totalSeconds = Math.floor(remaining / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  $("timer").textContent =
    `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;

  if (remaining <= 0) {
    clearInterval(timerInterval);
    finishExam(true);
  }
}

// ================================================
// FINISH EXAM
// ================================================

$("finish-button").addEventListener("click", showFinishConfirmation);
$("finish-button-mobile").addEventListener("click", showFinishConfirmation);

function showFinishConfirmation() {
  if (examFinished || isFinishing) return;

  const unanswered = examQuestions.filter(question =>
    !Object.prototype.hasOwnProperty.call(answers, question.id) ||
    String(answers[question.id]).trim() === ""
  ).length;

  $("confirm-message").textContent =
    unanswered > 0
      ? `У вас осталось ${unanswered} вопросов без ответа. Вы действительно хотите завершить экзамен?`
      : "Все вопросы заполнены. После завершения изменить ответы будет невозможно.";

  $("confirm-modal").classList.remove("hidden");
}

$("cancel-finish").addEventListener("click", () => {
  $("confirm-modal").classList.add("hidden");
});

$("confirm-finish").addEventListener("click", async () => {
  $("confirm-modal").classList.add("hidden");
  await finishExam(false);
});

async function finishExam(auto = false) {
  if (examFinished || isFinishing) return;

  isFinishing = true;

  if (timerInterval) clearInterval(timerInterval);

  $("finish-button").disabled = true;
  $("finish-button-mobile").disabled = true;

  try {
    await saveAllPendingAnswers();

    const data = await apiRequest(API.finish, {
      method: "POST",
      body: JSON.stringify({
        answers,
        automatic: auto
      })
    });

    examFinished = true;

    if (data.participant) {
      participant = data.participant;
    }

    if (data.certificateSerial) {
      participant = {
        ...participant,
        certificateSerial: data.certificateSerial
      };
    }

    saveLocalParticipant();

    await showResult();
  } catch (error) {
    alert(error.message);

    $("finish-button").disabled = false;
    $("finish-button-mobile").disabled = false;

    if (examDeadline && new Date(examDeadline).getTime() > Date.now()) {
      startTimer();
    }
  } finally {
    isFinishing = false;
  }
}

// ================================================
// RESULT STATISTICS
// ================================================

function showAnswerStatistics() {
  const answeredQuestions = examQuestions.filter(question =>
    Object.prototype.hasOwnProperty.call(answers, question.id) &&
    String(answers[question.id]).trim() !== ""
  );

  const tests = answeredQuestions.filter(question => question.type === "test");
  const open = answeredQuestions.filter(question => question.type === "open");

  $("result-answered").textContent = answeredQuestions.length;
  $("result-tests").textContent = tests.length;
  $("result-open").textContent = open.length;
  $("result-empty").textContent =
    Math.max(0, examQuestions.length - answeredQuestions.length);
}

// ================================================
// PUBLISHED RESULT
// ================================================

async function loadPublishedResult() {
  try {
    const data = await apiRequest(API.result);

    if (!data.published) {
      return false;
    }

    $("result-pending").classList.add("hidden");
    $("published-result").classList.remove("hidden");

    $("final-score").textContent =
      Number(data.score).toFixed(2).replace(/\.?0+$/, "");

    $("final-grade").textContent = data.grade || "—";

    $("final-test-score").textContent =
      `${data.testScore ?? "—"} / 90`;

    $("final-open-score").textContent =
      `${data.openScore ?? "—"} / 10`;

    $("result-publication-date").textContent =
      data.publishedAt
        ? `Дата публикации: ${new Date(data.publishedAt).toLocaleString("ru-RU")}`
        : "";

    const serial = data.certificateSerial || participant?.certificateSerial;

    if (serial) {
      $("certificate-serial").textContent = serial;

      const certificateUrl =
        data.certificateUrl ||
        `/api/certificate/download/${encodeURIComponent(serial)}`;

      $("certificate-download").href = certificateUrl;
      $("certificate-download").dataset.certificateUrl = certificateUrl;

      $("certificate-card").classList.remove("hidden");
      $("certificate-status").classList.add("hidden");
    }

    return true;
  } catch (error) {
    console.warn("Результат пока недоступен:", error);
    return false;
  }
}

// ================================================
// RESULT SCREEN
// ================================================

async function showResult() {
  examFinished = true;

  if (timerInterval) clearInterval(timerInterval);
  if (statusInterval) clearInterval(statusInterval);

  $("result-greeting").textContent =
    `Спасибо за участие${participant?.name ? `, ${participant.name}` : ""}!`;

  showAnswerStatistics();

  $("result-pending").classList.remove("hidden");
  $("published-result").classList.add("hidden");
  $("certificate-card").classList.add("hidden");
  $("certificate-status").classList.remove("hidden");

  showScreen("result-screen");

  const published = await loadPublishedResult();

  if (!published) {
    $("result-pending-status").textContent =
      "Ожидается ручная проверка открытых ответов и публикация итоговых результатов.";

    startResultPolling();
  }
}

// ================================================
// CHECK PUBLICATION PERIODICALLY
// ================================================

function startResultPolling() {
  if (resultInterval) clearInterval(resultInterval);

  resultInterval = setInterval(async () => {
    const published = await loadPublishedResult();

    if (published) {
      clearInterval(resultInterval);
      resultInterval = null;
    }
  }, 15000);
}

// Download the protected PDF with Telegram initData. A normal <a href>
// cannot attach the required authentication header, so the server rejects it.
$("certificate-download").addEventListener("click", async event => {
  event.preventDefault();
  const button = $("certificate-download");
  const url = button.dataset.certificateUrl || button.getAttribute("href");
  if (!url || url === "#") return;
  const originalText = button.textContent;
  button.textContent = "Подготавливаем сертификат...";
  button.style.pointerEvents = "none";
  try {
    const response = await fetch(url, {
      credentials: "same-origin",
      headers: { "X-Telegram-Init-Data": getTelegramInitData() }
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Не удалось получить PDF-сертификат.");
    }
    const blob = await response.blob();
    if (!blob.size) throw new Error("Сервер вернул пустой файл сертификата.");
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = (button.dataset.certificateSerial || "LAW-MAP-MOCK-certificate") + ".pdf";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
  } catch (error) {
    alert(error.message || "Не удалось скачать сертификат.");
  } finally {
    button.textContent = originalText;
    button.style.pointerEvents = "";
  }
});

// ================================================
// HOME BUTTON
// ================================================

$("home-button").addEventListener("click", () => {
  if (participant?.status === "completed" || examFinished) {
    showScreen("result-screen");
    return;
  }

  showScreen("home-screen");
});

// ================================================
// INITIALIZATION
// ================================================

async function initializeApp() {
  restoreLocalParticipant();

  await loadConfig();

  const restored = await restoreParticipant();

  if (!restored) {
    await initializeRegistration();
  }
}

initializeApp();
