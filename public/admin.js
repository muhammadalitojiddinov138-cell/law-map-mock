
"use strict";

const $ = id => document.getElementById(id);

let questions = [];
let participants = [];
let results = [];
let currentReview = null;
let calculationReady = false;

const pageNames = {
  overview: "Обзор",
  questions: "Задания",
  import: "Импорт PDF",
  participants: "Участники",
  results: "Проверка и результаты",
  certificates: "Сертификаты",
  schedule: "Расписание",
  "open-tests": "Открытое тестирование"
};

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      ...(options.body instanceof FormData ? {} : {
        "Content-Type": "application/json"
      }),
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || `Ошибка ${response.status}`);
  }

  return data;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[char]);
}

function showMessage(id, message, isError = false) {
  const element = $(id);
  if (!element) return;

  element.textContent = message;
  element.classList.toggle("error-message", isError);
}

function formatDate(value) {
  if (!value) return "—";

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";

  return date.toLocaleString("ru-RU", {
    timeZone: "Asia/Tashkent"
  });
}

function formatStatus(status) {
  const names = {
    registered: "Зарегистрирован",
    in_progress: "В процессе",
    completed: "Завершил экзамен",
    published: "Опубликовано"
  };

  return names[status] || status || "—";
}

function showPage(name) {
  document.querySelectorAll(".page").forEach(page => {
    page.classList.toggle("active", page.id === `page-${name}`);
  });

  document.querySelectorAll(".nav-button").forEach(button => {
    button.classList.toggle("active", button.dataset.page === name);
  });

  $("page-title").textContent = pageNames[name] || name;

  if (name === "overview") loadDashboard();
  if (name === "questions") loadQuestions();
  if (name === "participants") loadParticipants();
  if (name === "results") loadResults();
  if (name === "certificates") loadCertificates();
  if (name === "schedule") loadSchedule();
  if (name === "open-tests") loadOpenTestAdmin();
}

// --------------------------------------------------
// AUTHENTICATION
// --------------------------------------------------

async function checkSession() {
  try {
    const data = await api("/api/admin/me");

    $("login-screen").classList.toggle("hidden", data.authenticated);
    $("admin-app").classList.toggle("hidden", !data.authenticated);

    if (data.authenticated) {
      showPage("overview");
    }
  } catch {
    $("login-screen").classList.remove("hidden");
    $("admin-app").classList.add("hidden");
  }
}

$("login-form").addEventListener("submit", async event => {
  event.preventDefault();

  showMessage("login-error", "Выполняется вход...");

  try {
    await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({
        password: $("admin-password").value
      })
    });

    $("admin-password").value = "";
    await checkSession();
  } catch (error) {
    showMessage("login-error", error.message, true);
  }
});

$("logout-button").addEventListener("click", async () => {
  try {
    await api("/api/admin/logout", { method: "POST" });
  } finally {
    $("admin-app").classList.add("hidden");
    $("login-screen").classList.remove("hidden");
  }
});

// --------------------------------------------------
// NAVIGATION
// --------------------------------------------------

document.querySelectorAll(".nav-button").forEach(button => {
  button.addEventListener("click", () => {
    showPage(button.dataset.page);
  });
});

// --------------------------------------------------
// DASHBOARD
// --------------------------------------------------

async function loadDashboard() {
  try {
    const [stats, exam, resultData] = await Promise.all([
      api("/api/admin/stats"),
      api("/api/admin/exam"),
      api("/api/admin/results")
    ]);

    $("stat-questions").textContent = stats.questions ?? 0;
    $("stat-tests").textContent = stats.testQuestions ?? 0;
    $("stat-open").textContent = stats.openQuestions ?? 0;
    $("stat-participants").textContent = stats.participants ?? 0;
    $("stat-completed").textContent = stats.completed ?? 0;

    const list = Array.isArray(resultData) ? resultData : resultData.results || [];
    $("stat-published").textContent =
      list.filter(item => item.published || item.status === "published").length;

    $("stat-pending").textContent =
      list.filter(item => item.status === "completed" && !item.published).length;

    const schedule = exam.schedule || exam.state || {};
    const statusNames = {
      before_registration: "До регистрации",
      registration: "Регистрация открыта",
      waiting: "Ожидание экзамена",
      running: "Экзамен идёт",
      finished: "Экзамен завершён"
    };

    $("dashboard-exam-status").textContent =
      statusNames[schedule.status] || schedule.status || "—";

    $("dashboard-status-badge").textContent =
      statusNames[schedule.status] || "—";

    $("dashboard-registration-start").textContent =
      formatDate(schedule.registrationStart);

    $("dashboard-registration-end").textContent =
      formatDate(schedule.registrationDeadline);

    $("dashboard-exam-start").textContent =
      formatDate(schedule.examStart);

    $("dashboard-duration").textContent =
      `${schedule.durationMinutes || 90} минут`;
  } catch (error) {
    console.error(error);
  }
}

// --------------------------------------------------
// QUESTIONS
// --------------------------------------------------

async function loadQuestions() {
  try {
    questions = await api("/api/admin/questions");
    renderQuestions();
  } catch (error) {
    $("questions-list").textContent = error.message;
  }
}

function renderQuestions() {
  $("questions-list").innerHTML = questions.map((question, index) => `
    <article class="data-item">
      <div>
        <strong>${index + 1}. ${escapeHtml(question.text)}</strong>
        <p>${question.type === "test" ? "Тестовое задание" : "Открытое задание"}</p>
      </div>
      <div class="item-actions">
        <button class="button secondary" data-edit-question="${escapeHtml(question.id)}">Изменить</button>
        <button class="button danger" data-delete-question="${escapeHtml(question.id)}">Удалить</button>
      </div>
    </article>
  `).join("") || "<p>Заданий пока нет.</p>";

  document.querySelectorAll("[data-edit-question]").forEach(button => {
    button.addEventListener("click", () => {
      editQuestion(button.dataset.editQuestion);
    });
  });

  document.querySelectorAll("[data-delete-question]").forEach(button => {
    button.addEventListener("click", () => {
      deleteQuestion(button.dataset.deleteQuestion);
    });
  });
}

function updateQuestionFields() {
  const isTest = $("question-type").value === "test";

  $("question-options-wrap").classList.toggle("hidden", !isTest);
  $("question-open-wrap").classList.toggle("hidden", isTest);
}

$("question-type").addEventListener("change", updateQuestionFields);

$("add-question-button").addEventListener("click", () => {
  $("question-form").reset();
  $("question-id").value = "";
  $("question-form-title").textContent = "Новое задание";
  $("question-points").value = 1;
  $("correct-answer").value = 1;
  updateQuestionFields();
  $("question-form-card").classList.remove("hidden");
});

$("cancel-question").addEventListener("click", () => {
  $("question-form-card").classList.add("hidden");
});

function editQuestion(id) {
  const question = questions.find(item => item.id === id);
  if (!question) return;

  $("question-id").value = question.id;
  $("question-type").value = question.type;
  $("question-text").value = question.text || "";
  $("question-options").value = (question.options || []).join("\n");
  $("correct-answer").value = (question.correctIndex ?? 0) + 1;
  $("question-explanation").value = question.explanation || "";
  $("question-rubric").value = question.rubric || "";
  $("question-expected").value = question.expectedAnswer || "";
  $("question-points").value = question.maxPoints || 1;

  $("question-form-title").textContent = "Редактирование задания";
  updateQuestionFields();
  $("question-form-card").classList.remove("hidden");
  $("question-form-card").scrollIntoView({ behavior: "smooth" });
}

$("question-form").addEventListener("submit", async event => {
  event.preventDefault();

  const type = $("question-type").value;

  const body = {
    type,
    text: $("question-text").value,
    options: $("question-options").value
      .split("\n").map(item => item.trim()).filter(Boolean),
    correctIndex: Number($("correct-answer").value) - 1,
    explanation: $("question-explanation").value,
    rubric: $("question-rubric").value,
    expectedAnswer: $("question-expected").value,
    maxPoints: Number($("question-points").value)
  };

  const id = $("question-id").value;

  try {
    await api(id ? `/api/admin/questions/${id}` : "/api/admin/questions", {
      method: id ? "PUT" : "POST",
      body: JSON.stringify(body)
    });

    $("question-form-card").classList.add("hidden");
    await loadQuestions();
    showMessage("question-form-message", "Задание сохранено.");
  } catch (error) {
    showMessage("question-form-message", error.message, true);
  }
});

async function deleteQuestion(id) {
  if (!confirm("Удалить это задание?")) return;

  try {
    await api(`/api/admin/questions/${id}`, { method: "DELETE" });
    await loadQuestions();
  } catch (error) {
    alert(error.message);
  }
}

// --------------------------------------------------
// PDF IMPORT
// --------------------------------------------------

$("pdf-import-form").addEventListener("submit", async event => {
  event.preventDefault();

  const file = $("pdf-file").files[0];
  if (!file) return;

  const formData = new FormData();
  formData.append("pdf", file);

  $("pdf-upload-button").disabled = true;
  showMessage("pdf-import-error", "Обрабатываем PDF...");

  try {
    const data = await api("/api/admin/import/pdf", {
      method: "POST",
      body: formData
    });

    $("pdf-page-count").textContent = data.pages;
    $("pdf-extracted-text").value = data.text;
    $("pdf-preview-card").classList.remove("hidden");
    showMessage("pdf-import-error", "Текст извлечён. Проверьте его перед импортом.");
  } catch (error) {
    showMessage("pdf-import-error", error.message, true);
  } finally {
    $("pdf-upload-button").disabled = false;
  }
});

// --------------------------------------------------
// PARTICIPANTS
// --------------------------------------------------

async function loadParticipants() {
  try {
    participants = await api("/api/admin/participants");
    renderParticipants();
  } catch (error) {
    $("participants-list").textContent = error.message;
  }
}

function renderParticipants() {
  const search = ($("participant-search").value || "").toLowerCase();

  const filtered = participants.filter(item =>
    String(item.name || "").toLowerCase().includes(search)
  );

  $("participants-list").innerHTML = filtered.map(item => `
    <article class="data-item">
      <div>
        <strong>${escapeHtml(item.name)}</strong>
        <p>${escapeHtml(formatStatus(item.status))} · ${escapeHtml(formatDate(item.registeredAt))}</p>
      </div>
      <div>
        <span>${escapeHtml(item.contact || "")}</span>
      </div>
    </article>
  `).join("") || "<p>Участники не найдены.</p>";
}

$("participant-search").addEventListener("input", renderParticipants);
$("refresh-participants").addEventListener("click", loadParticipants);

// --------------------------------------------------
// RESULTS AND OPEN ANSWER REVIEW
// --------------------------------------------------

async function loadResults() {
  try {
    const data = await api("/api/admin/results");
    results = Array.isArray(data) ? data : data.results || [];
    renderResults();
  } catch (error) {
    $("results-list").textContent = error.message;
  }
}

function renderResults() {
  $("results-list").innerHTML = results.map(item => {
    const published = Boolean(item.published || item.status === "published");
    const checked = item.openReviewed === true;

    return `
      <article class="data-item">
        <div>
          <strong>${escapeHtml(item.name || item.participantName || "Участник")}</strong>
          <p>
            Статус: ${published ? "Опубликовано" : checked ? "Открытые ответы проверены" : "Ожидает проверки"}
          </p>
          ${item.score !== undefined ? `<p>Итог: ${escapeHtml(item.score)} / 100</p>` : ""}
        </div>
        <div class="item-actions">
          <button class="button primary" data-review="${escapeHtml(item.participantId)}">
            ${published ? "Просмотр" : "Проверить"}
          </button>
        </div>
      </article>
    `;
  }).join("") || "<p>Завершённых работ пока нет.</p>";

  document.querySelectorAll("[data-review]").forEach(button => {
    button.addEventListener("click", () => {
      openReview(button.dataset.review);
    });
  });
}

async function openReview(participantId) {
  try {
    const data = await api(`/api/admin/results/${encodeURIComponent(participantId)}/review`);
    currentReview = data;

    $("result-detail-name").textContent =
      data.participant?.name || data.name || "Работа участника";

    const openQuestions = data.openQuestions || [];

    $("result-detail-content").innerHTML = `
      <div class="review-summary">
        <p><strong>Участник:</strong> ${escapeHtml(data.participant?.name || data.name || "—")}</p>
        <p><strong>Статус:</strong> ${escapeHtml(data.participant?.status || "completed")}</p>
        <p><strong>Тестовых вопросов:</strong> ${escapeHtml(data.testCount ?? 35)}</p>
      </div>

      <h3>Проверка открытых ответов</h3>
      <p>За каждый открытый ответ можно выставить 0, 0,5 или 1 балл.</p>

      <div class="open-review-list">
        ${openQuestions.map((question, index) => {
          const score = question.score ?? question.manualScore ?? 0;

          return `
            <article class="review-question">
              <span class="eyebrow">ОТКРЫТЫЙ ВОПРОС ${index + 1}</span>
              <h3>${escapeHtml(question.text)}</h3>

              <div class="answer-box">
                <strong>Ответ участника</strong>
                <p>${escapeHtml(question.answer || "Ответ не предоставлен.")}</p>
              </div>

              <div class="answer-box">
                <strong>Критерии проверки</strong>
                <p>${escapeHtml(question.rubric || "—")}</p>
                ${question.expectedAnswer ? `<p><strong>Ожидаемый ответ:</strong> ${escapeHtml(question.expectedAnswer)}</p>` : ""}
              </div>

              <label for="open-score-${index}">Оценка</label>
              <select id="open-score-${index}" data-open-score="${escapeHtml(question.id)}">
                <option value="0" ${Number(score) === 0 ? "selected" : ""}>0 — неверно / нет ответа</option>
                <option value="0.5" ${Number(score) === 0.5 ? "selected" : ""}>0,5 — частично верно</option>
                <option value="1" ${Number(score) === 1 ? "selected" : ""}>1 — полностью верно</option>
              </select>
            </article>
          `;
        }).join("")}
      </div>

      <div class="form-actions">
        <button id="save-open-scores" class="button primary">Сохранить проверку</button>
      </div>
      <p id="review-message" class="form-message"></p>
    `;

    $("result-detail").classList.remove("hidden");

    const saveButton = $("save-open-scores");

    if (data.published || data.result?.published) {
      saveButton.disabled = true;
      saveButton.textContent = "Результат уже опубликован";
    } else {
      saveButton.addEventListener("click", saveOpenScores);
    }

    $("result-detail").scrollIntoView({ behavior: "smooth" });
  } catch (error) {
    alert(error.message);
  }
}

async function saveOpenScores() {
  if (!currentReview) return;

  const scores = {};

  document.querySelectorAll("[data-open-score]").forEach(select => {
    scores[select.dataset.openScore] = Number(select.value);
  });

  if (Object.keys(scores).length !== 10) {
    showMessage("review-message", "Нужно проверить все 10 открытых ответов.", true);
    return;
  }

  try {
    await api(
      `/api/admin/results/${encodeURIComponent(currentReview.participant?.id || currentReview.participantId)}/open-scores`,
      {
        method: "PUT",
        body: JSON.stringify({ scores })
      }
    );

    showMessage("review-message", "Проверка сохранена.");
    await loadResults();
  } catch (error) {
    showMessage("review-message", error.message, true);
  }
}

$("close-result-detail").addEventListener("click", () => {
  $("result-detail").classList.add("hidden");
  currentReview = null;
});

// --------------------------------------------------
// CALCULATION
// --------------------------------------------------

$("calculate-results").addEventListener("click", async () => {
  $("calculate-results").disabled = true;
  calculationReady = false;
  $("publish-area").classList.add("hidden");
  $("publish-confirm").checked = false;
  $("publish-results").disabled = true;

  showMessage("calculation-message", "Выполняется предварительный расчёт...");

  try {
    const data = await api("/api/admin/results/calculate", {
      method: "POST",
      body: JSON.stringify({})
    });

    const items = data.results || data.preview || [];

    $("calculation-results").innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Участник</th>
              <th>Тесты / 90</th>
              <th>Открытые / 10</th>
              <th>Итого / 100</th>
              <th>Категория</th>
            </tr>
          </thead>
          <tbody>
            ${items.map(item => `
              <tr>
                <td>${escapeHtml(item.name)}</td>
                <td>${escapeHtml(item.testScore)}</td>
                <td>${escapeHtml(item.openScore)}</td>
                <td><strong>${escapeHtml(item.score)}</strong></td>
                <td>${escapeHtml(item.grade)}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      <p class="form-hint">${escapeHtml(data.note || "Предварительный расчёт. Результаты пока не опубликованы.")}</p>
    `;

    calculationReady = items.length > 0;
    $("publish-area").classList.toggle("hidden", !calculationReady);

    showMessage(
      "calculation-message",
      calculationReady
        ? "Расчёт выполнен. Проверьте таблицу перед публикацией."
        : "Нет участников для расчёта."
    );

  } catch (error) {
    showMessage("calculation-message", error.message, true);
  } finally {
    $("calculate-results").disabled = false;
  }
});

$("publish-confirm").addEventListener("change", () => {
  $("publish-results").disabled =
    !calculationReady || !$("publish-confirm").checked;
});

// --------------------------------------------------
// PUBLISH RESULTS
// --------------------------------------------------

$("publish-results").addEventListener("click", async () => {
  if (!calculationReady || !$("publish-confirm").checked) {
    return;
  }

  const confirmed = confirm(
    "Опубликовать итоговые результаты? После публикации участники смогут увидеть баллы и получить сертификаты."
  );

  if (!confirmed) return;

  $("publish-results").disabled = true;
  showMessage("calculation-message", "Публикуем результаты...");

  try {
    const data = await api("/api/admin/results/publish", {
      method: "POST",
      body: JSON.stringify({ confirmed: true })
    });

    showMessage(
      "calculation-message",
      data.message || "Результаты опубликованы."
    );

    $("publish-area").classList.add("hidden");

    await Promise.all([
      loadResults(),
      loadDashboard(),
      loadCertificates()
    ]);
  } catch (error) {
    showMessage("calculation-message", error.message, true);
    $("publish-results").disabled = false;
  }
});

// --------------------------------------------------
// CERTIFICATES
// --------------------------------------------------

async function loadCertificates() {
  try {
    const data = await api("/api/admin/results");
    const items = Array.isArray(data) ? data : data.results || [];

    const published = items.filter(item =>
      item.published || item.status === "published"
    );

    $("certificates-list").innerHTML = published.map(item => `
      <article class="data-item">
        <div>
          <strong>${escapeHtml(item.name || "Участник")}</strong>
          <p>${escapeHtml(item.certificateSerial || "Сертификат не сформирован")}</p>
        </div>
        ${
          item.certificateSerial
            ? `<a class="button secondary" href="/api/admin/certificate/${encodeURIComponent(item.certificateSerial)}" target="_blank">Скачать PDF</a>`
            : ""
        }
      </article>
    `).join("") || "<p>Опубликованных сертификатов пока нет.</p>";

    $("certificates-caption").textContent =
      `Опубликовано сертификатов: ${published.length}`;
  } catch (error) {
    $("certificates-list").textContent = error.message;
  }
}

$("refresh-certificates").addEventListener("click", loadCertificates);

// --------------------------------------------------
// SCHEDULE
// --------------------------------------------------

async function loadSchedule() {
  try {
    const data = await api("/api/admin/exam");
    const schedule = data.schedule || data.state || {};

    $("schedule-status").textContent = formatStatus(schedule.status);
    $("schedule-registration-start").textContent =
      formatDate(schedule.registrationStart);
    $("schedule-registration-end").textContent =
      formatDate(schedule.registrationDeadline);
    $("schedule-exam-start").textContent =
      formatDate(schedule.examStart);
    $("schedule-duration").textContent =
      `${schedule.durationMinutes || 90} минут`;
  } catch (error) {
    console.error(error);
  }
}

// --------------------------------------------------
// REFRESH
// --------------------------------------------------

$("refresh-results").addEventListener("click", loadResults);

checkSession();
