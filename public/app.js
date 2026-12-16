
const tg = window.Telegram?.WebApp;

const API = {
  config: "/api/config",
  state: "/api/exam/state",
  registration: "/api/registration/status",
  register: "/api/register",
  participant: "/api/participant/me",
  questions: "/api/exam/questions",
  answer: "/api/exam/answer",
  finish: "/api/exam/finish"
};

const STORAGE_KEY = "lawMapMockParticipant";

let config = {
  totalQuestions: 45,
  testQuestions: 35,
  openQuestions: 10,
  durationMinutes: 90
};

let schedule = null;
let questions = [];
let answers = {};
let currentQuestion = 0;
let serverTimeOffset = 0;
let examEndTime = null;

let timerInterval = null;
let pollInterval = null;
let saveTimeout = null;

let examLoaded = false;
let isFinishing = false;
let participant = null;
let certificateSerial = null;

const $ = id => document.getElementById(id);

// --------------------------------------------------
// API
// --------------------------------------------------

function authHeaders(json = true) {
  const headers = {};

  if (json) {
    headers["Content-Type"] = "application/json";
  }

  headers["X-Telegram-Init-Data"] = tg?.initData || "";

  return headers;
}

async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...authHeaders(options.body !== undefined),
      ...(options.headers || {})
    }
  });

  let data = {};

  try {
    data = await response.json();
  } catch (_) {
    data = {};
  }

  if (!response.ok) {
    throw new Error(
      data.error ||
      data.message ||
      `Ошибка сервера (${response.status})`
    );
  }

  return data;
}

// --------------------------------------------------
// UI HELPERS
// --------------------------------------------------

function showScreen(screenId) {
  document.querySelectorAll(".screen").forEach(screen => {
    screen.classList.remove("active");
  });

  const target = $(screenId);

  if (target) {
    target.classList.add("active");
  }

  window.scrollTo({
    top: 0,
    behavior: "smooth"
  });
}

function setMessage(id, message, isError = false) {
  const element = $(id);

  if (!element) return;

  element.textContent = message;
  element.style.color = isError ? "#c0392b" : "";
}

function formatDateTime(value) {
  if (!value) return "Не указано";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "Не указано";
  }

  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "Asia/Tashkent",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function formatTime(seconds) {
  seconds = Math.max(0, Math.floor(seconds));

  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  return [
    String(hours).padStart(2, "0"),
    String(minutes).padStart(2, "0"),
    String(secs).padStart(2, "0")
  ].join(":");
}

function serverNow() {
  return Date.now() + serverTimeOffset;
}

function getScheduleStatus(data) {
  const now = serverNow();

  const registrationStart =
    new Date(data.registrationStart).getTime();

  const registrationDeadline =
    new Date(data.registrationDeadline).getTime();

  const examStart =
    new Date(data.examStart).getTime();

  const examEnd =
    new Date(data.examEnd).getTime();

  if (now < registrationStart) {
    return "before_registration";
  }

  if (now < registrationDeadline) {
    return "registration";
  }

  if (now < examStart) {
    return "waiting";
  }

  if (now < examEnd) {
    return "running";
  }

  return "finished";
}

function normalizeStatus(data) {
  const raw = String(data?.status || "").toLowerCase();

  if (["registration", "open", "register"].includes(raw)) {
    return "registration";
  }

  if (["waiting", "pending", "scheduled"].includes(raw)) {
    return "waiting";
  }

  if (["running", "active", "started"].includes(raw)) {
    return "running";
  }

  if (["finished", "ended", "completed"].includes(raw)) {
    return "finished";
  }

  return getScheduleStatus(data);
}

function getSavedParticipant() {
  try {
    return JSON.parse(
      localStorage.getItem(STORAGE_KEY) || "null"
    );
  } catch (_) {
    return null;
  }
}

function saveParticipant(data) {
  participant = data;

  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify(data)
  );
}

function telegramReady() {
  if (!tg || !tg.initData) {
    alert(
      "Открой платформу через Telegram-бота @law_map_mock_bot."
    );

    return false;
  }

  return true;
}

// --------------------------------------------------
// CONFIGURATION
// --------------------------------------------------

async function loadConfig() {
  try {
    const data = await apiRequest(API.config);

    config = {
      ...config,
      ...data
    };
  } catch (error) {
    console.warn(
      "Не удалось загрузить конфигурацию:",
      error.message
    );
  }

  updateStaticNumbers();
}

function updateStaticNumbers() {
  const total = Number(config.totalQuestions) || 45;
  const tests = Number(config.testQuestions) || 35;
  const open = Number(config.openQuestions) || 10;
  const duration = Number(config.durationMinutes) || 90;

  const cards = document.querySelectorAll(
    ".stats-grid .stat-card"
  );

  if (cards[0]?.querySelector("strong")) {
    cards[0].querySelector("strong").textContent = total;
  }

  if (cards[1]?.querySelector("strong")) {
    cards[1].querySelector("strong").textContent = duration;
  }

  const formatNumbers = document.querySelectorAll(".format-number");

  if (formatNumbers[0]) {
    formatNumbers[0].textContent = tests;
  }

  if (formatNumbers[1]) {
    formatNumbers[1].textContent = open;
  }

  const summary = document.querySelector(".registration-summary");

  if (summary) {
    const values = summary.querySelectorAll("strong");

    if (values[0]) values[0].textContent = total;
    if (values[1]) values[1].textContent = `${duration} минут`;
  }
}

// --------------------------------------------------
// SCHEDULE
// --------------------------------------------------

async function refreshSchedule() {
  const [stateResult, registrationResult] =
    await Promise.allSettled([
      apiRequest(API.state),
      apiRequest(API.registration)
    ]);

  if (stateResult.status !== "fulfilled") {
    throw stateResult.reason;
  }

  schedule = stateResult.value;

  if (registrationResult.status === "fulfilled") {
    schedule = {
      ...schedule,
      ...registrationResult.value
    };
  }

  if (schedule.serverTime) {
    serverTimeOffset =
      new Date(schedule.serverTime).getTime() - Date.now();
  }

  return normalizeStatus(schedule);
}

function updateWaitingScreen() {
  if (!schedule) return;

  if (participant?.name) {
    $("waiting-greeting").textContent =
      `${participant.name}, ты успешно зарегистрирован в LAW MAP MOCK.`;
  }

  const status = getScheduleStatus(schedule);

  if (status === "before_registration") {
    $("countdown").textContent =
      `Регистрация откроется: ${formatDateTime(schedule.registrationStart)}`;
  } else if (status === "registration") {
    $("countdown").textContent =
      `Регистрация закрывается: ${formatDateTime(schedule.registrationDeadline)}`;
  } else if (status === "waiting") {
    $("countdown").textContent =
      `Начало экзамена: ${formatDateTime(schedule.examStart)}`;
  }
}

function startPolling() {
  if (pollInterval) {
    clearInterval(pollInterval);
  }

  pollInterval = setInterval(async () => {
    try {
      const status = await refreshSchedule();

      if (status === "running" && participant && !examLoaded) {
        await beginExam();
      } else if (status === "waiting") {
        updateWaitingScreen();
      } else if (status === "finished" && !examLoaded) {
        $("countdown").textContent = "Время экзамена истекло.";
      }
    } catch (error) {
      console.warn(
        "Ошибка обновления статуса:",
        error.message
      );
    }
  }, 5000);
}

// --------------------------------------------------
// REGISTRATION
// --------------------------------------------------

async function handleStartButton() {
  try {
    const status = await refreshSchedule();

    if (status === "before_registration") {
      alert(
        `Регистрация ещё не открыта.\nНачало регистрации: ${formatDateTime(schedule.registrationStart)}`
      );

      return;
    }

    if (status === "registration") {
      showScreen("registration-screen");
      return;
    }

    if (status === "waiting") {
      if (!participant) {
        alert(
          "Регистрация уже закрыта. Участвовать могут только зарегистрированные участники."
        );

        return;
      }

      showScreen("waiting-screen");
      updateWaitingScreen();
      startPolling();

      return;
    }

    if (status === "running") {
      if (!participant) {
        alert(
          "Регистрация закрыта. Если ты уже регистрировался, открой Mini App через тот же Telegram-аккаунт."
        );

        return;
      }

      await beginExam();
      return;
    }

    alert("Экзамен завершён.");
  } catch (error) {
    alert(
      `Не удалось получить статус экзамена: ${error.message}`
    );
  }
}

async function registerParticipant() {
  if (!telegramReady()) return;

  const name = $("participant-name").value.trim();
  const contact = $("participant-contact").value.trim();

  if (!name || name.length < 3) {
    setMessage(
      "registration-message",
      "Введи фамилию и имя.",
      true
    );

    return;
  }

  if (!contact || contact.length < 3) {
    setMessage(
      "registration-message",
      "Укажи телефон или Telegram.",
      true
    );

    return;
  }

  const button = $("continue-button");

  button.disabled = true;
  button.textContent = "Регистрация...";

  try {
    const status = await refreshSchedule();

    if (status !== "registration") {
      throw new Error(
        "Регистрация уже закрыта или ещё не началась."
      );
    }

    const result = await apiRequest(API.register, {
      method: "POST",
      body: JSON.stringify({
        name,
        contact
      })
    });

    saveParticipant({
      name: result.participant?.name || name,
      contact,
      registered: true,
      status: result.participant?.status || "registered"
    });

    setMessage(
      "registration-message",
      "Регистрация успешно завершена."
    );

    showScreen("waiting-screen");
    updateWaitingScreen();
    startPolling();

  } catch (error) {
    setMessage(
      "registration-message",
      error.message,
      true
    );
  } finally {
    button.disabled = false;
    button.innerHTML = 'Зарегистрироваться <span>→</span>';
  }
}

// --------------------------------------------------
// EXAM LOADING
// --------------------------------------------------

async function beginExam() {
  if (!telegramReady() || examLoaded) return;

  try {
    const data = await apiRequest(API.questions);

    if (!Array.isArray(data.questions) ||
        data.questions.length === 0) {
      throw new Error(
        "Сервер пока не передал вопросы экзамена."
      );
    }

    questions = data.questions;
    answers = data.answers || {};
    currentQuestion = 0;

    if (data.serverTime) {
      serverTimeOffset =
        new Date(data.serverTime).getTime() - Date.now();
    }

    examEndTime = new Date(data.endTime).getTime();

    if (!Number.isFinite(examEndTime)) {
      throw new Error(
        "Сервер не передал корректное время окончания экзамена."
      );
    }

    examLoaded = true;

    if (pollInterval) {
      clearInterval(pollInterval);
      pollInterval = null;
    }

    showScreen("exam-screen");

    renderQuestion();
    renderNavigation();
    updateProgress();
    startTimer();

  } catch (error) {
    alert(
      `Не удалось загрузить экзамен: ${error.message}`
    );
  }
}

function isOpenQuestion(question) {
  const type = String(question.type || "").toLowerCase();

  return [
    "open",
    "text",
    "written"
  ].includes(type);
}

function getQuestionAnswer(question) {
  return answers[question.id] ?? "";
}

function setQuestionAnswer(question, answer) {
  answers[question.id] = answer;

  updateProgress();
  renderNavigation();

  scheduleAnswerSave(question.id, answer);
}

// --------------------------------------------------
// QUESTION DISPLAY
// --------------------------------------------------

function renderQuestion() {
  const question = questions[currentQuestion];

  if (!question) return;

  const open = isOpenQuestion(question);
  const number = currentQuestion + 1;

  $("question-counter").textContent =
    `Задание ${number} из ${questions.length}`;

  $("question-number").textContent =
    `ВОПРОС ${String(number).padStart(2, "0")}`;

  $("question-type").textContent =
    open
      ? "ОТКРЫТОЕ ЗАДАНИЕ"
      : "ТЕСТОВОЕ ЗАДАНИЕ";

  $("question-text").textContent =
    question.text || "Текст задания отсутствует.";

  const optionsContainer = $("answer-options");
  const openWrap = $("open-answer-wrap");

  optionsContainer.innerHTML = "";

  if (open) {
    openWrap.classList.remove("hidden");
    optionsContainer.classList.add("hidden");

    $("open-answer").value =
      getQuestionAnswer(question);

  } else {
    openWrap.classList.add("hidden");
    optionsContainer.classList.remove("hidden");

    const options = Array.isArray(question.options)
      ? question.options
      : [];

    options.forEach((option, index) => {
      const value = String(index);

      const selected =
        String(getQuestionAnswer(question)) === value;

      const button = document.createElement("button");

      button.type = "button";
      button.className =
        `answer-option${selected ? " selected" : ""}`;

      const letter = document.createElement("span");
      letter.className = "option-letter";
      letter.textContent = String.fromCharCode(65 + index);

      const text = document.createElement("span");
      text.className = "option-text";

      text.textContent =
        typeof option === "object"
          ? option.text || option.label || ""
          : String(option);

      button.append(letter, text);

      button.addEventListener("click", () => {
        setQuestionAnswer(question, value);
        renderQuestion();
      });

      optionsContainer.appendChild(button);
    });
  }

  $("prev-button").disabled = currentQuestion === 0;

  $("next-button").textContent =
    currentQuestion === questions.length - 1
      ? "Последнее задание"
      : "Следующее →";
}

function hasAnswer(question) {
  const value = getQuestionAnswer(question);

  return value !== null &&
    value !== undefined &&
    String(value).trim() !== "";
}

function updateProgress() {
  const total = questions.length;

  const answered = questions.filter(
    hasAnswer
  ).length;

  const percent = total
    ? Math.round((answered / total) * 100)
    : 0;

  $("progress-percent").textContent = `${percent}%`;
  $("progress-bar").style.width = `${percent}%`;
}

function renderNavigation() {
  const container = $("question-navigation");

  container.innerHTML = "";

  questions.forEach((question, index) => {
    const button = document.createElement("button");

    button.type = "button";
    button.className = "nav-question";
    button.textContent = String(index + 1);

    if (index === currentQuestion) {
      button.classList.add("current");
    }

    if (hasAnswer(question)) {
      button.classList.add("answered");
    }

    button.addEventListener("click", async () => {
      await saveCurrentAnswer();

      currentQuestion = index;

      renderQuestion();
      renderNavigation();
    });

    container.appendChild(button);
  });
}

// --------------------------------------------------
// ANSWER SAVING
// --------------------------------------------------

async function saveAnswer(questionId, answer) {
  try {
    await apiRequest(API.answer, {
      method: "POST",
      body: JSON.stringify({
        questionId,
        answer
      })
    });

    setMessage(
      "save-status",
      "Ответ сохранён."
    );

  } catch (error) {
    setMessage(
      "save-status",
      `Не удалось сохранить ответ: ${error.message}`,
      true
    );
  }
}

function scheduleAnswerSave(questionId, answer) {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
  }

  setMessage("save-status", "Сохранение...");

  saveTimeout = setTimeout(() => {
    saveTimeout = null;
    saveAnswer(questionId, answer);
  }, 450);
}

async function saveCurrentAnswer() {
  if (!examLoaded) return;

  if (saveTimeout) {
    clearTimeout(saveTimeout);
    saveTimeout = null;
  }

  const question = questions[currentQuestion];

  if (!question) return;

  if (isOpenQuestion(question)) {
    answers[question.id] = $("open-answer").value;
  }

  await saveAnswer(
    question.id,
    getQuestionAnswer(question)
  );
}

// --------------------------------------------------
// QUESTION NAVIGATION
// --------------------------------------------------

async function goNext() {
  if (currentQuestion >= questions.length - 1) {
    return;
  }

  await saveCurrentAnswer();

  currentQuestion++;

  renderQuestion();
  renderNavigation();
}

async function goPrevious() {
  if (currentQuestion <= 0) {
    return;
  }

  await saveCurrentAnswer();

  currentQuestion--;

  renderQuestion();
  renderNavigation();
}

// --------------------------------------------------
// TIMER
// --------------------------------------------------

function startTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
  }

  updateTimer();

  timerInterval = setInterval(
    updateTimer,
    1000
  );
}

function updateTimer() {
  if (!examEndTime) return;

  const remaining = Math.max(
    0,
    Math.ceil((examEndTime - serverNow()) / 1000)
  );

  $("timer").textContent = formatTime(remaining);

  if (remaining <= 0) {
    clearInterval(timerInterval);
    timerInterval = null;

    finishExam(true);
  }
}

// --------------------------------------------------
// FINISH EXAM
// --------------------------------------------------

function openFinishModal() {
  if (!examLoaded || isFinishing) return;

  const answered = questions.filter(
    hasAnswer
  ).length;

  const empty = questions.length - answered;

  $("confirm-message").textContent =
    `Отвечено: ${answered} из ${questions.length}. Неотвеченных заданий: ${empty}. После подтверждения изменить ответы будет нельзя.`;

  $("confirm-modal").classList.remove("hidden");
}

function closeFinishModal() {
  $("confirm-modal").classList.add("hidden");
}

async function finishExam(automatic = false) {
  if (!examLoaded || isFinishing) return;

  isFinishing = true;

  closeFinishModal();

  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }

  try {
    await saveCurrentAnswer();

    const result = await apiRequest(API.finish, {
      method: "POST",
      body: JSON.stringify({})
    });

    certificateSerial =
      result.certificateSerial || null;

    if (certificateSerial) {
      localStorage.setItem(
        `${STORAGE_KEY}_certificate`,
        certificateSerial
      );
    }

    showResult();

    if (result.certificateUrl) {
      prepareCertificateDownload(result.certificateUrl);
    }

    if (automatic) {
      $("result-greeting").textContent =
        "Время экзамена истекло. Твои ответы отправлены.";
    }

  } catch (error) {
    isFinishing = false;

    alert(
      `Не удалось завершить экзамен: ${error.message}`
    );
  }
}

function showResult() {
  const total = questions.length;

  const answered = questions.filter(
    hasAnswer
  ).length;

  const tests = questions.filter(
    q => !isOpenQuestion(q)
  );

  const opens = questions.filter(
    isOpenQuestion
  );

  const testAnswered = tests.filter(
    hasAnswer
  ).length;

  const openAnswered = opens.filter(
    hasAnswer
  ).length;

  $("result-answered").textContent =
    `${answered} / ${total}`;

  $("result-tests").textContent =
    `${testAnswered} / ${tests.length}`;

  $("result-open").textContent =
    `${openAnswered} / ${opens.length}`;

  $("result-empty").textContent =
    String(total - answered);

  if (participant?.name) {
    $("result-greeting").textContent =
      `${participant.name}, спасибо за участие в LAW MAP MOCK.`;
  }

  $("certificate-status").textContent =
    "Экзамен успешно завершён.";

  if (certificateSerial) {
    $("certificate-serial").textContent =
      `Серийный номер: ${certificateSerial}`;
  }

  examLoaded = false;

  showScreen("result-screen");
}

// --------------------------------------------------
// CERTIFICATE
// --------------------------------------------------

async function prepareCertificateDownload(url) {
  const link = $("certificate-download");

  if (!link) return;

  link.classList.remove("hidden");
  link.href = "#";

  link.onclick = async event => {
    event.preventDefault();

    try {
      const response = await fetch(url, {
        headers: authHeaders(false)
      });

      if (!response.ok) {
        throw new Error(
          "Не удалось получить PDF сертификата."
        );
      }

      const blob = await response.blob();

      const objectUrl = URL.createObjectURL(blob);

      const downloadLink =
        document.createElement("a");

      downloadLink.href = objectUrl;

      downloadLink.download =
        `LAW_MAP_MOCK_${certificateSerial || "certificate"}.pdf`;

      document.body.appendChild(downloadLink);

      downloadLink.click();
      downloadLink.remove();

      setTimeout(
        () => URL.revokeObjectURL(objectUrl),
        30000
      );

    } catch (error) {
      alert(error.message);
    }
  };
}

function restoreCertificate() {
  const serial = localStorage.getItem(
    `${STORAGE_KEY}_certificate`
  );

  if (!serial) return;

  certificateSerial = serial;

  $("certificate-serial").textContent =
    `Серийный номер: ${serial}`;

  $("certificate-status").textContent =
    "Сертификат был создан ранее.";
}

// --------------------------------------------------
// EVENT LISTENERS
// --------------------------------------------------

function attachEvents() {
  $("start-button")?.addEventListener(
    "click",
    handleStartButton
  );

  $("back-button")?.addEventListener("click", () => {
    showScreen("home-screen");
  });

  $("brand-home")?.addEventListener("click", event => {
    event.preventDefault();
    showScreen("home-screen");
  });

  $("continue-button")?.addEventListener(
    "click",
    registerParticipant
  );

  $("prev-button")?.addEventListener(
    "click",
    goPrevious
  );

  $("next-button")?.addEventListener(
    "click",
    goNext
  );

  $("open-answer")?.addEventListener("input", () => {
    const question = questions[currentQuestion];

    if (!question) return;

    setQuestionAnswer(
      question,
      $("open-answer").value
    );
  });

  $("finish-button")?.addEventListener(
    "click",
    openFinishModal
  );

  $("finish-button-mobile")?.addEventListener(
    "click",
    openFinishModal
  );

  $("cancel-finish")?.addEventListener(
    "click",
    closeFinishModal
  );

  $("confirm-finish")?.addEventListener(
    "click",
    () => finishExam(false)
  );

  $("home-button")?.addEventListener("click", () => {
    showScreen("home-screen");
  });

  $("confirm-modal")?.addEventListener("click", event => {
    if (event.target === $("confirm-modal")) {
      closeFinishModal();
    }
  });
}

// --------------------------------------------------
// APPLICATION INITIALIZATION
// --------------------------------------------------

async function initializeApp() {
  if (tg) {
    tg.ready();
    tg.expand();

    try {
      tg.setHeaderColor("#101b33");
      tg.setBackgroundColor("#101b33");
    } catch (_) {}
  }

  attachEvents();

  participant = getSavedParticipant();

  await loadConfig();

  if (!tg?.initData) {
    restoreCertificate();
    return;
  }

  try {
    const status = await refreshSchedule();

    // Получаем актуальную регистрацию с сервера
    const account = await apiRequest(API.participant);

    if (!account.registered || !account.participant) {
      participant = null;

      localStorage.removeItem(STORAGE_KEY);

      restoreCertificate();
      return;
    }

    participant = {
      ...account.participant,
      registered: true
    };

    saveParticipant(participant);

    // Участник уже завершил экзамен
    if (participant.status === "completed") {
      certificateSerial =
        participant.certificateSerial || null;

      $("result-greeting").textContent =
        `${participant.name}, экзамен уже завершён.`;

      $("result-answered").textContent = "—";
      $("result-tests").textContent = "—";
      $("result-open").textContent = "—";
      $("result-empty").textContent = "—";

      $("certificate-status").textContent =
        "Твой сертификат уже создан.";

      if (certificateSerial) {
        $("certificate-serial").textContent =
          `Серийный номер: ${certificateSerial}`;

        prepareCertificateDownload(
          `/api/certificate/download/${encodeURIComponent(certificateSerial)}`
        );
      }

      showScreen("result-screen");
      return;
    }

    // Экзамен уже идёт
    if (status === "running") {
      await beginExam();
      return;
    }

    // Ожидание старта
    if (status === "waiting" ||
        status === "before_registration" ||
        status === "registration") {
      showScreen("waiting-screen");

      updateWaitingScreen();
      startPolling();

      return;
    }

    if (status === "finished") {
      showScreen("waiting-screen");

      $("countdown").textContent =
        "Экзамен завершён.";

      return;
    }

  } catch (error) {
    console.warn(
      "Не удалось восстановить участника:",
      error.message
    );

    restoreCertificate();
  }
}

initializeApp();
