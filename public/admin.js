
const $ = id => document.getElementById(id);

let questions = [];
let editingId = null;
let toastTimer = null;

async function api(url, options = {}) {
  const response = await fetch(url, {
    credentials: "same-origin",
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (response.status === 401) {
    showLogin();
    throw new Error(data.error || "Необходима авторизация.");
  }

  if (!response.ok) {
    throw new Error(data.error || "Произошла ошибка.");
  }

  return data;
}

function showToast(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.add("show");

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove("show");
  }, 3000);
}

function showLogin() {
  $("login-screen").classList.remove("hidden");
  $("admin-app").classList.add("hidden");
}

function showAdmin() {
  $("login-screen").classList.add("hidden");
  $("admin-app").classList.remove("hidden");
  loadDashboard();
}

async function checkSession() {
  try {
    const result = await api("/api/admin/me");

    if (result.authenticated) {
      showAdmin();
    } else {
      showLogin();
    }
  } catch {
    showLogin();
  }
}

// LOGIN

$("login-form").addEventListener("submit", async event => {
  event.preventDefault();

  const password = $("admin-password").value;
  const button = $("login-button");
  const error = $("login-error");

  error.textContent = "";
  button.disabled = true;
  button.textContent = "Проверка...";

  try {
    await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ password })
    });

    $("admin-password").value = "";
    showAdmin();
    showToast("Добро пожаловать в панель управления.");
  } catch (err) {
    error.textContent = err.message;
  } finally {
    button.disabled = false;
    button.innerHTML = 'Войти в панель <span>→</span>';
  }
});

// LOGOUT

$("logout-button").addEventListener("click", async () => {
  try {
    await api("/api/admin/logout", { method: "POST" });
  } catch (error) {
    console.warn(error);
  }

  showLogin();
  showToast("Вы вышли из аккаунта.");
});

// NAVIGATION

function openPage(page) {
  const isQuestions = page === "questions";

  $("overview-page").classList.toggle("hidden", isQuestions);
  $("questions-page").classList.toggle("hidden", !isQuestions);

  $("page-title").textContent = isQuestions ? "База вопросов" : "Обзор";

  document.querySelectorAll(".nav-link").forEach(button => {
    button.classList.toggle("active", button.dataset.page === page);
  });

  if (isQuestions) {
    loadQuestions();
  } else {
    loadDashboard();
  }

  window.scrollTo({ top: 0, behavior: "smooth" });
}

document.querySelectorAll("[data-page]").forEach(button => {
  button.addEventListener("click", () => {
    openPage(button.dataset.page);
  });
});

// DASHBOARD

async function loadDashboard() {
  try {
    const stats = await api("/api/admin/stats");

    $("stat-questions").textContent = stats.questions ?? 0;
    $("stat-tests").textContent = stats.testQuestions ?? 0;
    $("stat-open").textContent = stats.openQuestions ?? 0;
    $("stat-participants").textContent = stats.participants ?? 0;
  } catch (error) {
    console.error(error);
  }
}

$("refresh-stats").addEventListener("click", loadDashboard);

// QUESTION FORM

function setQuestionType() {
  const type = $("question-type").value;

  $("test-fields").classList.toggle("hidden", type !== "test");
  $("open-fields").classList.toggle("hidden", type !== "open");
}

$("question-type").addEventListener("change", setQuestionType);

function openQuestionForm(question = null) {
  editingId = question ? question.id : null;

  $("question-form").reset();
  $("question-type").value = question?.type || "test";
  $("question-text").value = question?.text || "";

  if (question?.type === "test") {
    $("question-options").value = question.options.join("\n");
    $("correct-answer").value = String(question.correctIndex);
    $("question-explanation").value = question.explanation || "";
  }

  if (question?.type === "open") {
    $("question-rubric").value = question.rubric || "";
    $("question-expected").value = question.expectedAnswer || "";
    $("question-points").value = question.maxPoints || 1;
  }

  $("question-form-title").textContent =
    question ? "Редактирование задания" : "Новое задание";

  $("save-question").textContent =
    question ? "Сохранить изменения" : "Сохранить задание";

  $("form-error").textContent = "";
  setQuestionType();

  $("question-form-card").classList.remove("hidden");

  $("question-form-card").scrollIntoView({
    behavior: "smooth",
    block: "start"
  });
}

function closeQuestionForm() {
  $("question-form-card").classList.add("hidden");
  $("question-form").reset();
  editingId = null;
  setQuestionType();
}

$("new-question-button").addEventListener("click", () => {
  openQuestionForm();
});

$("close-question-form").addEventListener("click", closeQuestionForm);
$("cancel-question").addEventListener("click", closeQuestionForm);

// SAVE QUESTION

$("question-form").addEventListener("submit", async event => {
  event.preventDefault();

  const type = $("question-type").value;

  const body = {
    type,
    text: $("question-text").value.trim()
  };

  if (type === "test") {
    body.options = $("question-options").value
      .split("\n")
      .map(item => item.trim())
      .filter(Boolean);

    body.correctIndex = Number($("correct-answer").value);
    body.explanation = $("question-explanation").value.trim();
  } else {
    body.rubric = $("question-rubric").value.trim();
    body.expectedAnswer = $("question-expected").value.trim();
    body.maxPoints = Number($("question-points").value);
  }

  const button = $("save-question");
  const error = $("form-error");

  error.textContent = "";
  button.disabled = true;
  button.textContent = "Сохранение...";

  try {
    if (editingId) {
      await api(`/api/admin/questions/${encodeURIComponent(editingId)}`, {
        method: "PUT",
        body: JSON.stringify(body)
      });

      showToast("Изменения сохранены.");
    } else {
      await api("/api/admin/questions", {
        method: "POST",
        body: JSON.stringify(body)
      });

      showToast("Задание добавлено.");
    }

    closeQuestionForm();
    await loadQuestions();
    await loadDashboard();
  } catch (err) {
    error.textContent = err.message;
  } finally {
    button.disabled = false;
    button.textContent = editingId
      ? "Сохранить изменения"
      : "Сохранить задание";
  }
});

// QUESTION LIST

function createElement(tag, className, text) {
  const element = document.createElement(tag);

  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;

  return element;
}

function renderQuestions() {
  const container = $("questions-list");
  const filter = $("question-filter").value;

  const filtered = questions.filter(question =>
    filter === "all" || question.type === filter
  );

  container.innerHTML = "";

  $("question-total").textContent = questions.length;
  $("question-test-total").textContent =
    questions.filter(q => q.type === "test").length;
  $("question-open-total").textContent =
    questions.filter(q => q.type === "open").length;

  $("question-list-caption").textContent = questions.length
    ? `Всего заданий: ${questions.length}`
    : "Пока нет добавленных вопросов";

  if (!filtered.length) {
    const empty = createElement("div", "empty-state");
    empty.append(
      createElement("div", "empty-icon", "▤"),
      createElement("h3", "", "Задания не найдены"),
      createElement("p", "", "Добавь новое задание или выбери другой фильтр.")
    );

    container.appendChild(empty);
    return;
  }

  filtered.forEach((question, index) => {
    const row = createElement("article", "question-row");
    const main = createElement("div", "question-row-main");
    const top = createElement("div", "question-row-top");

    const tag = createElement(
      "span",
      `question-tag ${question.type === "open" ? "open" : ""}`,
      question.type === "test" ? "ТЕСТ" : "ОТКРЫТЫЙ ОТВЕТ"
    );

    const number = createElement("span", "", `№ ${index + 1}`);
    top.append(tag, number);

    const text = createElement("p", "", question.text);

    main.append(top, text);

    const actions = createElement("div", "question-row-actions");

    const editButton = createElement("button", "small-action", "Изменить");
    editButton.type = "button";
    editButton.addEventListener("click", () => {
      openQuestionForm(question);
    });

    const deleteButton = createElement(
      "button",
      "small-action delete",
      "Удалить"
    );

    deleteButton.type = "button";
    deleteButton.addEventListener("click", async () => {
      const confirmed = window.confirm(
        "Удалить это задание? Действие нельзя отменить."
      );

      if (!confirmed) return;

      try {
        await api(
          `/api/admin/questions/${encodeURIComponent(question.id)}`,
          { method: "DELETE" }
        );

        showToast("Задание удалено.");
        await loadQuestions();
        await loadDashboard();
      } catch (error) {
        showToast(error.message);
      }
    });

    actions.append(editButton, deleteButton);
    row.append(main, actions);
    container.appendChild(row);
  });
}

async function loadQuestions() {
  try {
    questions = await api("/api/admin/questions");
    renderQuestions();
  } catch (error) {
    console.error(error);
  }
}

$("question-filter").addEventListener("change", renderQuestions);

// INITIALIZATION

setQuestionType();
checkSession();
