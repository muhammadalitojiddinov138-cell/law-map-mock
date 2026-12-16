
const $ = (id) => document.getElementById(id);

let questions = [];
let participants = [];
let results = [];
let editingQuestionId = null;
let currentPage = "overview";

const pageTitles = {
  overview: "Обзор",
  questions: "База вопросов",
  import: "Импорт PDF",
  participants: "Участники",
  results: "Результаты",
  certificates: "Сертификаты",
  schedule: "Расписание"
};

function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleString("ru-RU", {
    timeZone: "Asia/Tashkent",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function getArray(data, keys = []) {
  if (Array.isArray(data)) return data;
  for (const key of keys) {
    if (Array.isArray(data?.[key])) return data[key];
  }
  return [];
}

function showToast(message, type = "success") {
  const toast = $("toast");
  if (!toast) return;
  toast.textContent = message;
  toast.className = `toast show ${type}`;
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    toast.className = "toast";
  }, 3500);
}

async function api(url, options = {}) {
  const requestOptions = {
    credentials: "same-origin",
    ...options,
    headers: { ...(options.headers || {}) }
  };

  if (requestOptions.body && !(requestOptions.body instanceof FormData)) {
    requestOptions.headers["Content-Type"] =
      requestOptions.headers["Content-Type"] || "application/json";
  }

  const response = await fetch(url, requestOptions);
  const contentType = response.headers.get("content-type") || "";
  const data = contentType.includes("application/json")
    ? await response.json()
    : await response.text();

  if (response.status === 401 && url !== "/api/admin/login") {
    showLogin();
    throw new Error("Сессия администратора завершена. Войдите снова.");
  }

  if (!response.ok || (data && data.success === false)) {
    throw new Error(data?.message || data?.error || "Не удалось выполнить запрос.");
  }

  return data;
}

/* -------------------------
   AUTHENTICATION
------------------------- */

function showLogin() {
  $("login-screen")?.classList.remove("hidden");
  $("admin-app")?.classList.add("hidden");
}

function showAdmin() {
  $("login-screen")?.classList.add("hidden");
  $("admin-app")?.classList.remove("hidden");
  openPage("overview");
  loadDashboard();
}

$("login-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();

  const button = $("login-button");
  const error = $("login-error");
  error.textContent = "";
  button.disabled = true;
  button.textContent = "Выполняется вход...";

  try {
    await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({
        password: $("admin-password").value
      })
    });

    $("admin-password").value = "";
    showAdmin();
    showToast("Вы успешно вошли в панель.");
  } catch (err) {
    error.textContent = err.message;
  } finally {
    button.disabled = false;
    button.innerHTML = 'Войти в панель <span>→</span>';
  }
});

$("logout-button")?.addEventListener("click", async () => {
  try {
    await api("/api/admin/logout", { method: "POST" });
  } catch (err) {
    console.warn(err);
  }
  showLogin();
  showToast("Вы вышли из панели.");
});

async function checkSession() {
  try {
    await api("/api/admin/me");
    showAdmin();
  } catch {
    showLogin();
  }
}

/* -------------------------
   NAVIGATION
------------------------- */

function openPage(page) {
  if (!pageTitles[page]) return;

  currentPage = page;

  document.querySelectorAll(".admin-page").forEach((section) => {
    section.classList.add("hidden");
  });

  $(`${page}-page`)?.classList.remove("hidden");

  document.querySelectorAll(".nav-link").forEach((button) => {
    button.classList.toggle("active", button.dataset.page === page);
  });

  if ($("page-title")) {
    $("page-title").textContent = pageTitles[page];
  }

  if (page === "questions") loadQuestions();
  if (page === "participants") loadParticipants();
  if (page === "results") loadResults();
  if (page === "certificates") loadCertificates();
  if (page === "schedule") loadSchedule();
}

document.querySelectorAll("[data-page]").forEach((button) => {
  button.addEventListener("click", () => {
    openPage(button.dataset.page);
  });
});

/* -------------------------
   DASHBOARD
------------------------- */

async function loadDashboard() {
  try {
    const [stats, exam] = await Promise.all([
      api("/api/admin/stats"),
      api("/api/admin/exam").catch(() => null)
    ]);

    $("stat-questions").textContent =
      stats.totalQuestions ?? stats.questions ?? 0;

    $("stat-tests").textContent =
      stats.testQuestions ?? stats.tests ?? 0;

    $("stat-open").textContent =
      stats.openQuestions ?? stats.open ?? 0;

    $("stat-participants").textContent =
      stats.totalParticipants ?? stats.participants ?? 0;

    $("stat-completed").textContent =
      stats.completed ?? stats.completedAttempts ?? 0;

    $("stat-progress").textContent =
      stats.inProgress ?? stats.activeAttempts ?? 0;

    $("stat-certificates").textContent =
      stats.certificates ?? stats.certificatesIssued ?? 0;

    $("stat-results").textContent =
      stats.totalResults ?? stats.results ?? 0;

    if (exam) updateDashboardSchedule(exam);
  } catch (err) {
    showToast(err.message, "error");
  }
}

function updateDashboardSchedule(data) {
  const state = data.state || data;
  const statusNames = {
    before_registration: "Регистрация ещё не открыта",
    registration_open: "Регистрация открыта",
    registration_closed: "Ожидание начала экзамена",
    waiting: "Ожидание начала экзамена",
    running: "Экзамен проходит",
    finished: "Экзамен завершён"
  };

  $("dashboard-exam-status").textContent =
    statusNames[state.status] || state.status || "Статус неизвестен";

  $("dashboard-status-badge").textContent =
    state.status === "running" ? "Идёт экзамен" :
    state.status === "finished" ? "Завершён" :
    state.status === "registration_open" ? "Регистрация открыта" :
    "По расписанию";

  $("dashboard-registration-start").textContent =
    formatDate(state.registrationStart);

  $("dashboard-registration-end").textContent =
    formatDate(state.registrationDeadline);

  $("dashboard-exam-start").textContent =
    formatDate(state.examStart);

  $("dashboard-duration").textContent =
    `${state.durationMinutes ?? 90} минут`;
}

$("refresh-stats")?.addEventListener("click", loadDashboard);

/* -------------------------
   QUESTIONS
------------------------- */

async function loadQuestions() {
  const container = $("questions-list");
  container.innerHTML = '<div class="empty-state">Загрузка вопросов...</div>';

  try {
    const data = await api("/api/admin/questions");
    questions = getArray(data, ["questions", "items"]);
    renderQuestions();
  } catch (err) {
    container.innerHTML =
      `<div class="empty-state">${escapeHTML(err.message)}</div>`;
  }
}

function renderQuestions() {
  const filter = $("question-filter")?.value || "all";
  const filtered = questions.filter((question) =>
    filter === "all" || question.type === filter
  );

  const tests = questions.filter((q) => q.type === "test").length;
  const open = questions.filter((q) => q.type === "open").length;

  $("question-total").textContent = questions.length;
  $("question-test-total").textContent = tests;
  $("question-open-total").textContent = open;
  $("question-list-caption").textContent =
    `Показано ${filtered.length} из ${questions.length}`;

  if (!filtered.length) {
    $("questions-list").innerHTML =
      '<div class="empty-state">Вопросов пока нет. Добавь первое задание.</div>';
    return;
  }

  $("questions-list").innerHTML = filtered.map((question, index) => {
    const typeName = question.type === "open" ? "Открытый вопрос" : "Тест";
    const options = Array.isArray(question.options)
      ? question.options
      : [];

    return `
      <article class="question-row">
        <div class="question-row-main">
          <div class="question-row-top">
            <span class="status-badge">${typeName}</span>
            <small>№ ${index + 1}</small>
          </div>
          <strong>${escapeHTML(question.text)}</strong>
          ${
            question.type === "test"
              ? `<div class="question-options-preview">
                  ${options.map((option, i) =>
                    `<span>${String.fromCharCode(65 + i)}. ${escapeHTML(option)}</span>`
                  ).join("")}
                </div>`
              : `<small>Максимальный балл: ${escapeHTML(question.points ?? 1)}</small>`
          }
        </div>
        <div class="question-row-actions">
          <button class="secondary-button" data-edit-question="${escapeHTML(question.id)}">
            Изменить
          </button>
          <button class="danger-button" data-delete-question="${escapeHTML(question.id)}">
            Удалить
          </button>
        </div>
      </article>
    `;
  }).join("");

  $("questions-list").querySelectorAll("[data-edit-question]").forEach((button) => {
    button.addEventListener("click", () => {
      const question = questions.find(
        (item) => String(item.id) === button.dataset.editQuestion
      );
      if (question) editQuestion(question);
    });
  });

  $("questions-list").querySelectorAll("[data-delete-question]").forEach((button) => {
    button.addEventListener("click", () => {
      deleteQuestion(button.dataset.deleteQuestion);
    });
  });
}

$("question-filter")?.addEventListener("change", renderQuestions);

function setQuestionTypeFields() {
  const type = $("question-type").value;
  $("test-fields")?.classList.toggle("hidden", type !== "test");
  $("open-fields")?.classList.toggle("hidden", type !== "open");
}

$("question-type")?.addEventListener("change", setQuestionTypeFields);

function openQuestionForm(question = null) {
  editingQuestionId = question?.id ?? null;
  $("question-form").reset();

  $("question-form-title").textContent =
    question ? "Редактировать задание" : "Новое задание";

  $("question-type").value = question?.type || "test";
  $("question-text").value = question?.text || "";

  $("question-options").value = Array.isArray(question?.options)
    ? question.options.join("\n")
    : "";

  $("correct-answer").value = String(
    question?.correctAnswer ?? question?.correct ?? 0
  );

  $("question-explanation").value =
    question?.explanation || "";

  $("question-rubric").value =
    question?.rubric || "";

  $("question-expected").value =
    question?.expectedAnswer || question?.expected || "";

  $("question-points").value = question?.points ?? 1;

  $("form-error").textContent = "";
  setQuestionTypeFields();
  $("question-form-card").classList.remove("hidden");
  $("question-form-card").scrollIntoView({ behavior: "smooth" });
}

function editQuestion(question) {
  openQuestionForm(question);
}

function closeQuestionForm() {
  editingQuestionId = null;
  $("question-form-card")?.classList.add("hidden");
  $("question-form")?.reset();
}

$("new-question-button")?.addEventListener("click", () => {
  openQuestionForm();
});

$("close-question-form")?.addEventListener("click", closeQuestionForm);
$("cancel-question")?.addEventListener("click", closeQuestionForm);

$("question-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();

  const type = $("question-type").value;
  const text = $("question-text").value.trim();

  if (!text) {
    $("form-error").textContent = "Введите текст задания.";
    return;
  }

  const question = {
    type,
    text
  };

  if (type === "test") {
    const options = $("question-options").value
      .split("\n")
      .map((item) => item.trim())
      .filter(Boolean);

    if (options.length !== 4) {
      $("form-error").textContent =
        "Для тестового вопроса необходимо ровно 4 варианта ответа.";
      return;
    }

    question.options = options;
    question.correctAnswer = Number($("correct-answer").value);
    question.explanation = $("question-explanation").value.trim();
  } else {
    question.rubric = $("question-rubric").value.trim();
    question.expectedAnswer = $("question-expected").value.trim();
    question.points = Number($("question-points").value) || 1;

    if (!question.rubric) {
      $("form-error").textContent =
        "Укажи критерии проверки открытого вопроса.";
      return;
    }
  }

  const button = $("save-question");
  button.disabled = true;
  button.textContent = "Сохранение...";

  try {
    const editing = editingQuestionId !== null;
    const url = editing
      ? `/api/admin/questions/${encodeURIComponent(editingQuestionId)}`
      : "/api/admin/questions";

    await api(url, {
      method: editing ? "PUT" : "POST",
      body: JSON.stringify(question)
    });

    closeQuestionForm();
    await loadQuestions();
    await loadDashboard();
    showToast(editing ? "Задание обновлено." : "Задание добавлено.");
  } catch (err) {
    $("form-error").textContent = err.message;
  } finally {
    button.disabled = false;
    button.textContent = "Сохранить задание";
  }
});

async function deleteQuestion(id) {
  if (!confirm("Точно удалить это задание?")) return;

  try {
    await api(`/api/admin/questions/${encodeURIComponent(id)}`, {
      method: "DELETE"
    });

    await loadQuestions();
    await loadDashboard();
    showToast("Задание удалено.");
  } catch (err) {
    showToast(err.message, "error");
  }
}

/* -------------------------
   PDF IMPORT
------------------------- */

$("pdf-import-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();

  const file = $("pdf-file").files[0];
  const error = $("pdf-import-error");
  const button = $("pdf-upload-button");

  error.textContent = "";

  if (!file) {
    error.textContent = "Выбери PDF-файл.";
    return;
  }

  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
    error.textContent = "Можно загрузить только PDF-файл.";
    return;
  }

  if (file.size > 15 * 1024 * 1024) {
    error.textContent = "Размер файла не должен превышать 15 МБ.";
    return;
  }

  const formData = new FormData();
  formData.append("pdf", file);

  button.disabled = true;
  button.textContent = "Извлечение текста...";

  try {
    const data = await api("/api/admin/import/pdf", {
      method: "POST",
      body: formData
    });

    $("pdf-extracted-text").value = data.text || "";
    $("pdf-page-count").textContent =
      `${data.pages ?? "?"} стр.`;

    $("pdf-preview-card").classList.remove("hidden");
    $("pdf-preview-card").scrollIntoView({ behavior: "smooth" });

    showToast(data.message || "Текст PDF извлечён.");
  } catch (err) {
    error.textContent = err.message;
  } finally {
    button.disabled = false;
    button.textContent = "Загрузить и извлечь текст";
  }
});

/* -------------------------
   PARTICIPANTS
------------------------- */

async function loadParticipants() {
  $("participants-list").innerHTML =
    '<div class="empty-state">Загрузка участников...</div>';

  try {
    const data = await api("/api/admin/participants");
    participants = getArray(data, ["participants", "items"]);
    renderParticipants();
  } catch (err) {
    $("participants-list").innerHTML =
      `<div class="empty-state">${escapeHTML(err.message)}</div>`;
  }
}

function renderParticipants() {
  const search = ($("participant-search")?.value || "").toLowerCase();

  const completed = participants.filter((p) =>
    p.completed || p.status === "completed" || p.finishedAt
  ).length;

  const progress = participants.filter((p) =>
    p.inProgress || p.status === "running" || p.status === "in_progress"
  ).length;

  $("participants-total").textContent = participants.length;
  $("participants-completed").textContent = completed;
  $("participants-progress").textContent = progress;

  const filtered = participants.filter((p) => {
    const name = `${p.firstName || ""} ${p.lastName || ""} ${p.name || ""}`.toLowerCase();
    return name.includes(search);
  });

  if (!filtered.length) {
    $("participants-list").innerHTML =
      '<div class="empty-state">Участники не найдены.</div>';
    return;
  }

  $("participants-list").innerHTML = filtered.map((p, index) => {
    const name = p.name ||
      [p.firstName, p.lastName].filter(Boolean).join(" ") ||
      "Участник";

    const status = p.completed || p.status === "completed" || p.finishedAt
      ? "Завершил экзамен"
      : p.inProgress || p.status === "running" || p.status === "in_progress"
        ? "В процессе"
        : "Зарегистрирован";

    return `
      <article class="data-row">
        <div>
          <strong>${escapeHTML(name)}</strong>
          <small>${escapeHTML(p.username ? "@" + p.username : "Telegram ID: " + (p.telegramId || p.userId || "—"))}</small>
        </div>
        <div class="data-row-meta">
          <span class="status-badge">${status}</span>
          <small>${formatDate(p.registeredAt || p.createdAt)}</small>
        </div>
      </article>
    `;
  }).join("");
}

$("refresh-participants")?.addEventListener("click", loadParticipants);
$("participant-search")?.addEventListener("input", renderParticipants);

/* -------------------------
   RESULTS
------------------------- */

async function loadResults() {
  $("results-list").innerHTML =
    '<div class="empty-state">Загрузка результатов...</div>';

  try {
    const data = await api("/api/admin/results");
    results = getArray(data, ["results", "items"]);
    renderResults();
  } catch (err) {
    $("results-list").innerHTML =
      `<div class="empty-state">${escapeHTML(err.message)}</div>`;
  }
}

function renderResults() {
  $("results-caption").textContent =
    `Всего записей: ${results.length}`;

  if (!results.length) {
    $("results-list").innerHTML =
      '<div class="empty-state">Результатов пока нет.</div>';
    return;
  }

  $("results-list").innerHTML = results.map((result, index) => {
    const name = result.name ||
      result.participantName ||
      [result.firstName, result.lastName].filter(Boolean).join(" ") ||
      "Участник";

    const serial = result.certificateSerial || result.serial || "";
    const score = result.score ?? result.totalScore ?? "—";

    return `
      <article class="data-row">
        <div>
          <strong>${escapeHTML(name)}</strong>
          <small>${formatDate(result.finishedAt || result.completedAt || result.createdAt)}</small>
        </div>
        <div class="data-row-meta">
          <span class="status-badge">Баллы: ${escapeHTML(score)}</span>
          <button class="secondary-button" data-result-index="${index}">
            Подробнее
          </button>
        </div>
      </article>
    `;
  }).join("");

  $("results-list").querySelectorAll("[data-result-index]").forEach((button) => {
    button.addEventListener("click", () => {
      showResultDetail(results[Number(button.dataset.resultIndex)]);
    });
  });
}

function showResultDetail(result) {
  const name = result.name ||
    result.participantName ||
    [result.firstName, result.lastName].filter(Boolean).join(" ") ||
    "Участник";

  $("result-detail-name").textContent = name;

  const answers = result.answers || result.responses || {};
  let answerHTML = "";

  if (Array.isArray(answers)) {
    answerHTML = answers.map((answer, index) => `
      <div class="answer-detail">
        <strong>Ответ ${index + 1}</strong>
        <p>${escapeHTML(
          typeof answer === "object"
            ? answer.answer ?? answer.value ?? JSON.stringify(answer)
            : answer
        )}</p>
      </div>
    `).join("");
  } else if (answers && typeof answers === "object") {
    answerHTML = Object.entries(answers).map(([key, answer]) => `
      <div class="answer-detail">
        <strong>Вопрос ${escapeHTML(key)}</strong>
        <p>${escapeHTML(
          typeof answer === "object"
            ? answer.answer ?? answer.value ?? JSON.stringify(answer)
            : answer
        )}</p>
      </div>
    `).join("");
  }

  $("result-detail-content").innerHTML = `
    <div class="schedule-grid">
      <div><span>Баллы</span><strong>${escapeHTML(result.score ?? result.totalScore ?? "—")}</strong></div>
      <div><span>Завершение</span><strong>${formatDate(result.finishedAt || result.completedAt)}</strong></div>
      <div><span>Сертификат</span><strong>${escapeHTML(result.certificateSerial || result.serial || "—")}</strong></div>
    </div>
    <h3>Ответы участника</h3>
    ${answerHTML || '<p class="muted-text">Ответы в записи отсутствуют.</p>'}
  `;

  $("result-detail").classList.remove("hidden");
  $("result-detail").scrollIntoView({ behavior: "smooth" });
}

$("refresh-results")?.addEventListener("click", loadResults);
$("close-result-detail")?.addEventListener("click", () => {
  $("result-detail").classList.add("hidden");
});

/* -------------------------
   CERTIFICATES
------------------------- */

async function loadCertificates() {
  $("certificates-list").innerHTML =
    '<div class="empty-state">Загрузка сертификатов...</div>';

  try {
    const data = await api("/api/admin/results");
    const allResults = getArray(data, ["results", "items"]);

    const certificates = allResults.filter((item) =>
      item.certificateSerial || item.serial || item.certificate
    );

    $("certificates-caption").textContent =
      `Выдано сертификатов: ${certificates.length}`;

    if (!certificates.length) {
      $("certificates-list").innerHTML =
        '<div class="empty-state">Выданных сертификатов пока нет.</div>';
      return;
    }

    $("certificates-list").innerHTML = certificates.map((item) => {
      const name = item.name ||
        item.participantName ||
        [item.firstName, item.lastName].filter(Boolean).join(" ") ||
        "Участник";

      const serial = item.certificateSerial ||
        item.serial ||
        item.certificate?.serial ||
        "";

      return `
        <article class="data-row">
          <div>
            <strong>${escapeHTML(name)}</strong>
            <small>Серийный номер: ${escapeHTML(serial || "—")}</small>
          </div>
          ${
            serial
              ? `<a class="secondary-button" href="/api/certificate/download/${encodeURIComponent(serial)}" target="_blank" rel="noopener">Открыть PDF</a>`
              : `<span class="status-badge">Выдан</span>`
          }
        </article>
      `;
    }).join("");
  } catch (err) {
    $("certificates-list").innerHTML =
      `<div class="empty-state">${escapeHTML(err.message)}</div>`;
  }
}

$("refresh-certificates")?.addEventListener("click", loadCertificates);

/* -------------------------
   EXAM SCHEDULE
------------------------- */

async function loadSchedule() {
  try {
    const data = await api("/api/admin/exam");
    const state = data.state || data;

    const statusNames = {
      before_registration: "Регистрация ещё не открыта",
      registration_open: "Регистрация открыта",
      registration_closed: "Регистрация закрыта",
      waiting: "Ожидание начала экзамена",
      running: "Экзамен проходит",
      finished: "Экзамен завершён"
    };

    $("schedule-status-title").textContent =
      statusNames[state.status] || state.status || "Неизвестно";

    $("schedule-status-badge").textContent =
      state.status === "running" ? "Идёт экзамен" :
      state.status === "finished" ? "Завершён" :
      state.status === "registration_open" ? "Открыта регистрация" :
      "По расписанию";

    $("schedule-registration-start").textContent =
      formatDate(state.registrationStart);

    $("schedule-registration-end").textContent =
      formatDate(state.registrationDeadline);

    $("schedule-exam-start").textContent =
      formatDate(state.examStart);

    $("schedule-exam-end").textContent =
      formatDate(state.examEnd);

    $("schedule-duration").textContent =
      `${state.durationMinutes ?? 90} минут`;

    $("schedule-server-time").textContent =
      formatDate(state.serverTime);
  } catch (err) {
    $("schedule-status-title").textContent = "Не удалось загрузить";
    showToast(err.message, "error");
  }
}

$("refresh-schedule")?.addEventListener("click", loadSchedule);

/* -------------------------
   START
------------------------- */

document.addEventListener("DOMContentLoaded", () => {
  checkSession();
});
