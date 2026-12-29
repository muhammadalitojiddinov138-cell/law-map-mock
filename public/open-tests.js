(() => {
  const $ = id => document.getElementById(id);
  let currentVariantId = null;
  let currentQuestions = [];
  let answers = {};
  let saveTimer = null;
  let referralStatusTimer = null;
  let referralRefreshInProgress = false;

  const tg = window.Telegram?.WebApp;
  const api = async (url, options = {}) => {
    const response = await fetch(url, {
      credentials: "same-origin",
      ...options,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        "X-Telegram-Init-Data": tg?.initData || "",
        ...(options.headers || {})
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Ошибка сервера.");
    return data;
  };
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"
  })[c]);
  const fmt = value => value ? new Date(value).toLocaleString("ru-RU", { timeZone:"Asia/Tashkent" }) : "—";

  function showScreen(id) {
    document.querySelectorAll(".screen").forEach(screen => screen.classList.remove("active"));
    $(id)?.classList.add("active");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  function showOpenTests() {
    showScreen("open-tests-screen");
    $("open-test-taking").classList.add("hidden");
    $("open-test-result").classList.add("hidden");
    $("open-test-variants").classList.remove("hidden");
    refresh();
    if (referralStatusTimer) clearInterval(referralStatusTimer);
    referralStatusTimer = setInterval(() => {
      if ($("open-tests-screen")?.classList.contains("active") &&
          $("open-test-taking")?.classList.contains("hidden") &&
          !referralRefreshInProgress) {
        refresh();
      }
    }, 5000);
  }
  function goHome() {
    if (referralStatusTimer) clearInterval(referralStatusTimer);
    referralStatusTimer = null;
    showScreen("home-screen");
  }

  async function refresh() {
    if (referralRefreshInProgress) return;
    referralRefreshInProgress = true;
    if (!$("open-test-variants").innerHTML.trim()) {
      $("open-test-variants").innerHTML = "<p>Загрузка вариантов...</p>";
    }
    try {
      const data = await api("/api/open-tests/status");
      $("open-test-access-status").textContent = data.referralVerified
        ? "Приглашение подтверждено. Доступ открыт."
        : "Доступ закрыт: сначала пригласи одного человека в канал.";
      $("open-test-invite").disabled = Boolean(data.referralVerified);
      $("open-test-variants").innerHTML = (data.variants || []).map(v => {
        const completed = v.status === "completed";
        const inProgress = v.status === "in_progress";
        const status = completed
          ? (v.analysisOpen ? "Завершён — анализ доступен до " + fmt(v.analysisExpiresAt) : "Окно анализа закрыто")
          : inProgress ? "Есть незавершённая попытка" : "Готов к прохождению";
        let action = "";
        if (!data.referralVerified) action = '<button class="button primary full-width" disabled>Сначала пригласи участника</button>';
        else if (completed && v.analysisOpen) action = '<button class="button primary full-width" data-open-result="' + escapeHtml(v.id) + '">Посмотреть результат и анализ</button>';
        else if (completed) action = '<button class="button secondary full-width" data-download-certificate="' + escapeHtml(v.certificateSerial || "") + '">Скачать сертификат</button>';
        else action = '<button class="button primary full-width" data-start-variant="' + escapeHtml(v.id) + '">' + (inProgress ? "Продолжить тест" : "Начать тест") + '</button>';
        const cert = completed && v.certificateSerial && v.analysisOpen
          ? '<button class="button secondary full-width" data-download-certificate="' + escapeHtml(v.certificateSerial) + '">Скачать сертификат</button>' : "";
        return '<article class="notice-card"><h3>' + escapeHtml(v.title) + '</h3><p>Заданий: ' + escapeHtml(v.questionCount) + '</p><p>' + escapeHtml(status) + '</p><p>Результат и анализ доступны 72 часа после завершения. Сертификат остаётся доступен после этого срока.</p>' + action + cert + '</article>';
      }).join("") || "<p>Опубликованных вариантов пока нет.</p>";
    } catch (error) {
      $("open-test-access-status").textContent = error.message;
      $("open-test-variants").innerHTML = "";
    } finally {
      referralRefreshInProgress = false;
    }
  }

  function renderQuestions() {
    $("open-test-questions").innerHTML = currentQuestions.map((q, index) => {
      const answer = answers[q.id] ?? "";
      const control = q.type === "test"
        ? '<div class="open-test-options" role="radiogroup" aria-label="Варианты ответа">' + (q.options || []).map((option, optionIndex) =>
            '<label class="open-test-option' + (String(answer) === String(optionIndex) ? ' selected' : '') + '"><input type="radio" name="open-answer-' + escapeHtml(q.id) + '" value="' + optionIndex + '" ' + (String(answer) === String(optionIndex) ? "checked" : "") + '> <span class="open-test-option-letter">' + String.fromCharCode(65 + optionIndex) + '</span> <span class="open-test-option-text">' + escapeHtml(option) + '</span></label>'
          ).join("") + '</div>'
        : '<div class="open-test-open-answer"><label for="open-answer-field-' + escapeHtml(q.id) + '">Твой ответ</label><textarea id="open-answer-field-' + escapeHtml(q.id) + '" class="open-test-text-answer" data-open-answer="' + escapeHtml(q.id) + '" rows="5" placeholder="Впиши полный ответ сюда...">' + escapeHtml(answer) + '</textarea><span class="open-test-answer-hint">Ответ сохраняется автоматически</span></div>';
      return '<article class="review-question open-test-question"><div class="open-test-question-top"><span class="eyebrow">ВОПРОС ' + (index + 1) + ' / ' + currentQuestions.length + '</span><span class="open-test-type">' + (q.type === "test" ? "Выбери один ответ" : "Открытый вопрос") + '</span></div><h3>' + escapeHtml(q.text) + '</h3>' + control + '</article>';
    }).join("");
  }

  async function saveAnswers() {
    if (!currentVariantId) return;
    $("open-test-save-state").textContent = "Сохраняем ответы...";
    try {
      await api("/api/open-tests/" + encodeURIComponent(currentVariantId) + "/answers", {
        method: "PUT", body: JSON.stringify({ answers })
      });
      $("open-test-save-state").textContent = "Ответы сохранены.";
    } catch (error) {
      $("open-test-save-state").textContent = error.message;
    }
  }

  async function startVariant(id) {
    try {
      const data = await api("/api/open-tests/" + encodeURIComponent(id) + "/start", { method:"POST", body:"{}" });
      currentVariantId = id;
      currentQuestions = data.questions || [];
      answers = data.answers || {};
      $("open-test-taking-title").textContent = "Открытое тестирование";
      renderQuestions();
      $("open-test-variants").classList.add("hidden");
      $("open-test-result").classList.add("hidden");
      $("open-test-taking").classList.remove("hidden");
      window.scrollTo({ top: $("open-test-taking").offsetTop, behavior:"smooth" });
    } catch (error) { alert(error.message); }
  }

  async function showResult(id) {
    try {
      const data = await api("/api/open-tests/" + encodeURIComponent(id) + "/result");
      const r = data.result;
      const resultCertificate = $("open-test-result-certificate");
      if (resultCertificate) {
        resultCertificate.dataset.serial = data.certificateSerial || "";
        resultCertificate.classList.toggle("hidden", !data.certificateSerial);
      }
      $("open-test-result-content").innerHTML =
        '<p><strong>Завершён:</strong> ' + escapeHtml(fmt(data.completedAt)) + '</p>' +
        '<p><strong>Пробный балл:</strong> ' + escapeHtml(r.score75) + ' / 75</p>' +
        '<p><strong>Ориентировочная категория:</strong> ' + escapeHtml(r.grade) + '</p>' +
        '<p><strong>Правильных ответов:</strong> ' + escapeHtml(r.totalCorrect) + ' из ' + escapeHtml(r.total) + ' (' + escapeHtml(r.percent) + '%)</p>' +
        '<p><strong>Тестовые:</strong> ' + escapeHtml(r.testCorrect) + '/' + escapeHtml(r.testTotal) + ' · <strong>Открытые:</strong> ' + escapeHtml(r.openCorrect) + '/' + escapeHtml(r.openTotal) + '</p>' +
        '<p><strong>Rasch θ (предварительно):</strong> ' + escapeHtml(r.theta) + '</p>' +
        '<p class="form-message">' + escapeHtml(r.scoringNote) + '</p>' +
        '<p>Анализ доступен до: ' + escapeHtml(fmt(data.analysisExpiresAt)) + '</p>' +
        '<h3>Разбор ответов</h3>' +
        data.analysis.map((q, i) => {
          const userOptionIndex = q.type === "test" && q.answer !== null && q.answer !== undefined && q.answer !== "" ? Number(q.answer) : -1;
          const userAnswer = q.type === "test"
            ? (q.options?.[userOptionIndex] !== undefined ? String.fromCharCode(65 + userOptionIndex) + " — " + q.options[userOptionIndex] : "Нет ответа")
            : (q.answer || "Нет ответа");
          const correctAnswer = q.type === "test"
            ? (q.options?.[q.correctIndex] !== undefined ? String.fromCharCode(65 + q.correctIndex) + " — " + q.options[q.correctIndex] : "—")
            : (q.expectedAnswer || (q.expectedAnswers || []).join(" / "));
          return '<article class="review-question"><span class="eyebrow">ВОПРОС ' + (i+1) + '</span><h3>' + escapeHtml(q.text) + '</h3><p><strong>Твой ответ:</strong> ' + escapeHtml(userAnswer) + '</p><p><strong>Правильный ответ:</strong> ' + escapeHtml(correctAnswer) + '</p><p>' + (q.correct ? "Верно" : "Неверно") + '</p></article>';
        }).join("");
      $("open-test-variants").classList.add("hidden");
      $("open-test-taking").classList.add("hidden");
      $("open-test-result").classList.remove("hidden");
      window.scrollTo({ top: $("open-test-result").offsetTop, behavior:"smooth" });
    } catch (error) { alert(error.message); }
  }

  async function downloadCertificate(serial) {
    if (!serial) return;
    const button = document.querySelector('[data-download-certificate="' + serial + '"]') ||
      ($("open-test-result-certificate")?.dataset.serial === serial ? $("open-test-result-certificate") : null);
    const oldText = button?.textContent;
    if (button) { button.disabled = true; button.textContent = "Готовим сертификат..."; }
    try {
      const ticket = await api("/api/open-tests/certificate/" + encodeURIComponent(serial) + "/ticket", {
        method:"POST", body:"{}"
      });
      const url = new URL(ticket.downloadUrl, window.location.origin).href;
      if (typeof tg?.downloadFile === "function") {
        tg.downloadFile({ url, file_name: serial + ".pdf" }, wasDownloaded => {
          if (!wasDownloaded) alert("Скачивание отменено. Нажми «Скачать сертификат PDF» ещё раз.");
        });
      } else {
        window.location.href = url;
      }
    } catch (error) {
      alert(error.message || "Не удалось подготовить сертификат.");
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = oldText || "Скачать сертификат";
      }
    }
  }

  $("open-tests-button")?.addEventListener("click", showOpenTests);
  $("open-tests-back")?.addEventListener("click", goHome);
  $("open-test-invite")?.addEventListener("click", async () => {
    const button = $("open-test-invite");
    button.disabled = true;
    $("open-test-invite-message").textContent = "Создаём персональную ссылку...";
    try {
      const data = await api("/api/open-tests/invite", { method:"POST", body:"{}" });
      if (data.inviteLink) {
        $("open-test-invite-link").href = data.inviteLink;
        $("open-test-invite-link").textContent = data.inviteLink;
        $("open-test-invite-link").classList.remove("hidden");
        $("open-test-copy-invite").classList.remove("hidden");
        $("open-test-invite-message").textContent = "Отправь ссылку одному человеку. Он откроет бота, вступит в канал и нажмёт «Я вступил(а), проверить».";
      } else if (data.verified) $("open-test-invite-message").textContent = "Приглашение уже подтверждено.";
      await refresh();
    } catch (error) { $("open-test-invite-message").textContent = error.message; }
    finally { button.disabled = false; }
  });

  $("open-test-copy-invite")?.addEventListener("click", async () => {
    const link = $("open-test-invite-link")?.href;
    if (!link) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(link);
      } else {
        const field = document.createElement("textarea");
        field.value = link;
        field.style.position = "fixed";
        field.style.opacity = "0";
        document.body.appendChild(field);
        field.select();
        const copied = document.execCommand("copy");
        field.remove();
        if (!copied) throw new Error("Копирование недоступно. Нажми и удерживай ссылку, чтобы скопировать её.");
      }
      $("open-test-invite-message").textContent = "Персональная ссылка скопирована. Отправь её приглашённому человеку.";
    } catch (error) {
      $("open-test-invite-message").textContent = error.message || "Не удалось скопировать ссылку. Нажми и удерживай её.";
    }
  });

  $("open-test-variants")?.addEventListener("click", event => {
    const start = event.target.closest("[data-start-variant]");
    const result = event.target.closest("[data-open-result]");
    const cert = event.target.closest("[data-download-certificate]");
    if (start) startVariant(start.dataset.startVariant);
    if (result) showResult(result.dataset.openResult);
    if (cert) downloadCertificate(cert.dataset.downloadCertificate);
  });
  $("open-test-questions")?.addEventListener("change", event => {
    const radio = event.target.closest('input[type="radio"]');
    if (radio) {
      const qid = radio.name.replace("open-answer-", "");
      answers[qid] = radio.value;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveAnswers, 650);
    }
  });
  $("open-test-questions")?.addEventListener("input", event => {
    const field = event.target.closest("[data-open-answer]");
    if (field) {
      answers[field.dataset.openAnswer] = field.value;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveAnswers, 650);
    }
  });
  $("open-test-finish")?.addEventListener("click", async () => {
    if (!confirm("Завершить вариант? После этого изменить ответы будет нельзя.")) return;
    clearTimeout(saveTimer);
    const button = $("open-test-finish");
    button.disabled = true;
    try {
      const data = await api("/api/open-tests/" + encodeURIComponent(currentVariantId) + "/finish", {
        method:"POST", body:JSON.stringify({ answers })
      });
      alert("Вариант завершён. Сертификат уже готов и доступен для скачивания. Результат и анализ доступны 72 часа.");
      $("open-test-taking").classList.add("hidden");
      await refresh();
      showResult(currentVariantId);
    } catch (error) { alert(error.message); }
    finally { button.disabled = false; }
  });
  $("open-test-cancel")?.addEventListener("click", async () => {
    clearTimeout(saveTimer);
    await saveAnswers();
    $("open-test-taking").classList.add("hidden");
    $("open-test-variants").classList.remove("hidden");
    await refresh();
  });
  $("open-test-result-certificate")?.addEventListener("click", event => {
    const serial = event.currentTarget.dataset.serial;
    if (serial) downloadCertificate(serial);
  });
  $("open-test-result-close")?.addEventListener("click", () => {
    $("open-test-result").classList.add("hidden");
    $("open-test-variants").classList.remove("hidden");
    refresh();
  });
})();