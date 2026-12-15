
const tg = window.Telegram?.WebApp;

if (tg) {
  tg.ready();
  tg.expand();
  tg.setHeaderColor?.("#101b33");
  tg.setBackgroundColor?.("#f5f6f8");
}

const TOTAL = 45;
const TEST_TOTAL = 35;
const DURATION = 120 * 60;

const screens = [
  "home-screen",
  "registration-screen",
  "exam-screen",
  "result-screen"
];

let participant = { name: "", contact: "" };
let currentQuestion = 0;
let remainingSeconds = DURATION;
let timerInterval = null;
let answers = Array(TOTAL).fill("");
let examStarted = false;

const $ = (id) => document.getElementById(id);

function showScreen(id) {
  screens.forEach(screen => {
    $(screen).classList.toggle("active", screen === id);
  });
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function createQuestions() {
  return Array.from({ length: TOTAL }, (_, index) => ({
    number: index + 1,
    type: index < TEST_TOTAL ? "test" : "open",
    text: index < TEST_TOTAL
      ? `Тестовое задание ${index + 1}. Здесь будет размещён вопрос по юриспруденции.`
      : `Открытое задание ${index - TEST_TOTAL + 1}. Здесь будет размещено задание, требующее самостоятельного ответа.`,
    options: index < TEST_TOTAL
      ? [
          "Вариант ответа A",
          "Вариант ответа B",
          "Вариант ответа C",
          "Вариант ответа D"
        ]
      : []
  }));
}

const questions = createQuestions();

async function loadConfig() {
  try {
    const response = await fetch("/api/config");
    if (!response.ok) throw new Error("Config unavailable");
    return await response.json();
  } catch (error) {
    console.error("Ошибка загрузки конфигурации:", error);
    return null;
  }
}

function saveProgress() {
  try {
    localStorage.setItem("lawmapmock-progress", JSON.stringify({
      participant,
      currentQuestion,
      remainingSeconds,
      answers,
      examStarted
    }));
  } catch (error) {
    console.warn("Не удалось сохранить прогресс", error);
  }
}

function clearProgress() {
  localStorage.removeItem("lawmapmock-progress");
}

function showQuestion() {
  const question = questions[currentQuestion];
  const isTest = question.type === "test";

  $("question-counter").textContent =
    `Задание ${currentQuestion + 1} из ${TOTAL}`;

  $("question-number").textContent =
    `ВОПРОС ${String(currentQuestion + 1).padStart(2, "0")}`;

  $("question-type").textContent =
    isTest ? "ТЕСТОВОЕ ЗАДАНИЕ" : "ОТКРЫТОЕ ЗАДАНИЕ";

  $("question-text").textContent = question.text;

  $("answer-options").innerHTML = "";
  $("open-answer-wrap").classList.toggle("hidden", isTest);

  if (isTest) {
    question.options.forEach((option, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "answer-option";

      if (answers[currentQuestion] === String(index)) {
        button.classList.add("selected");
      }

      const letter = document.createElement("span");
      letter.className = "option-letter";
      letter.textContent = String.fromCharCode(65 + index);

      const text = document.createElement("span");
      text.textContent = option;

      button.append(letter, text);

      button.addEventListener("click", () => {
        answers[currentQuestion] = String(index);
        saveProgress();
        showQuestion();
      });

      $("answer-options").appendChild(button);
    });
  } else {
    $("open-answer").value = answers[currentQuestion] || "";
  }

  $("prev-button").disabled = currentQuestion === 0;
  $("prev-button").style.opacity =
    currentQuestion === 0 ? ".45" : "1";

  $("next-button").textContent =
    currentQuestion === TOTAL - 1 ? "К навигации ↑" : "Следующее →";

  updateProgress();
  renderNavigation();
}

function updateProgress() {
  const answered = answers.filter(answer => answer.trim() !== "").length;
  const percent = Math.round(((currentQuestion + 1) / TOTAL) * 100);

  $("progress-bar").style.width = `${percent}%`;
  $("progress-percent").textContent = `${percent}%`;
}

function renderNavigation() {
  const container = $("question-navigation");
  container.innerHTML = "";

  questions.forEach((question, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "nav-question";
    button.textContent = index + 1;

    if (answers[index].trim() !== "") {
      button.classList.add("answered");
    }

    if (index === currentQuestion) {
      button.classList.add("current");
    }

    button.addEventListener("click", () => {
      saveCurrentAnswer();
      currentQuestion = index;
      showQuestion();
      saveProgress();
    });

    container.appendChild(button);
  });
}

function saveCurrentAnswer() {
  if (currentQuestion >= TEST_TOTAL) {
    answers[currentQuestion] = $("open-answer").value.trim();
  }
}

function goNext() {
  saveCurrentAnswer();

  if (currentQuestion < TOTAL - 1) {
    currentQuestion++;
    showQuestion();
  } else {
    renderNavigation();
    $("question-navigation").scrollIntoView({
      behavior: "smooth",
      block: "center"
    });
  }

  saveProgress();
}

function goPrevious() {
  saveCurrentAnswer();

  if (currentQuestion > 0) {
    currentQuestion--;
    showQuestion();
    saveProgress();
  }
}

function formatTime(seconds) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  return [hours, minutes, secs]
    .map(value => String(value).padStart(2, "0"))
    .join(":");
}

function updateTimer() {
  $("timer").textContent = formatTime(remainingSeconds);

  if (remainingSeconds <= 300) {
    $("timer").style.color = "#ff9c9c";
  }

  if (remainingSeconds <= 0) {
    clearInterval(timerInterval);
    finishExam(true);
    return;
  }

  remainingSeconds--;
  saveProgress();
}

function startTimer() {
  clearInterval(timerInterval);
  updateTimer();
  timerInterval = setInterval(updateTimer, 1000);
}

function startExam() {
  participant.name = $("participant-name").value.trim();
  participant.contact = $("participant-contact").value.trim();

  if (participant.name.length < 3) {
    alert("Пожалуйста, введи фамилию и имя.");
    $("participant-name").focus();
    return;
  }

  if (participant.contact.length < 3) {
    alert("Пожалуйста, укажи телефон или Telegram.");
    $("participant-contact").focus();
    return;
  }

  answers = Array(TOTAL).fill("");
  currentQuestion = 0;
  remainingSeconds = DURATION;
  examStarted = true;

  saveProgress();
  showScreen("exam-screen");
  showQuestion();
  startTimer();
}

function openFinishModal() {
  saveCurrentAnswer();

  const answered = answers.filter(a => a.trim() !== "").length;
  const empty = TOTAL - answered;

  $("confirm-message").textContent =
    `Отвечено: ${answered} из ${TOTAL}. Неотвеченных заданий: ${empty}. Ты действительно хочешь завершить экзамен?`;

  $("confirm-modal").classList.remove("hidden");
}

function closeFinishModal() {
  $("confirm-modal").classList.add("hidden");
}

function finishExam(auto = false) {
  saveCurrentAnswer();
  clearInterval(timerInterval);
  timerInterval = null;

  const testAnswered = answers
    .slice(0, TEST_TOTAL)
    .filter(a => a.trim() !== "").length;

  const openAnswered = answers
    .slice(TEST_TOTAL)
    .filter(a => a.trim() !== "").length;

  const totalAnswered = testAnswered + openAnswered;

  $("result-greeting").textContent =
    `${participant.name}, ${auto ? "время экзамена истекло." : "спасибо за участие в LAW MAP MOCK."}`;

  $("result-answered").textContent = `${totalAnswered} / ${TOTAL}`;
  $("result-tests").textContent = `${testAnswered} / ${TEST_TOTAL}`;
  $("result-open").textContent = `${openAnswered} / 10`;
  $("result-empty").textContent = TOTAL - totalAnswered;

  closeFinishModal();
  clearProgress();
  examStarted = false;

  showScreen("result-screen");
}

$("start-button").addEventListener("click", () => {
  showScreen("registration-screen");
});

$("brand-home").addEventListener("click", (event) => {
  event.preventDefault();

  if (!examStarted) {
    showScreen("home-screen");
  }
});

$("back-button").addEventListener("click", () => {
  showScreen("home-screen");
});

$("continue-button").addEventListener("click", startExam);

$("prev-button").addEventListener("click", goPrevious);
$("next-button").addEventListener("click", goNext);

$("open-answer").addEventListener("input", () => {
  answers[currentQuestion] = $("open-answer").value.trim();
  saveProgress();
  renderNavigation();
});

$("finish-button").addEventListener("click", openFinishModal);
$("finish-button-mobile").addEventListener("click", openFinishModal);

$("cancel-finish").addEventListener("click", closeFinishModal);

$("confirm-finish").addEventListener("click", () => {
  finishExam(false);
});

$("home-button").addEventListener("click", () => {
  clearProgress();
  participant = { name: "", contact: "" };
  $("participant-name").value = "";
  $("participant-contact").value = "";
  showScreen("home-screen");
});

window.addEventListener("beforeunload", saveCurrentAnswer);

loadConfig();
