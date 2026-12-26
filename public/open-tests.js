(() => {
  const $ = id => document.getElementById(id);
  const api = async (url, options = {}) => {
    const tg = window.Telegram?.WebApp;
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

  function showOpenTests() {
    document.querySelectorAll(".screen").forEach(screen => screen.classList.remove("active"));
    $("open-tests-screen").classList.add("active");
    window.scrollTo({ top: 0, behavior: "smooth" });
    refresh();
  }
  function goHome() {
    document.querySelectorAll(".screen").forEach(screen => screen.classList.remove("active"));
    $("home-screen").classList.add("active");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  async function refresh() {
    $("open-test-variants").innerHTML = "<p>Загрузка вариантов...</p>";
    try {
      const data = await api("/api/open-tests/status");
      $("open-test-access-status").textContent = data.referralVerified
        ? "Приглашение подтверждено. Доступ открыт."
        : "Доступ пока закрыт: сначала пригласи одного человека в канал.";
      $("open-test-variants").innerHTML = (data.variants || []).map(v => {
        const status = v.status === "completed"
          ? (v.analysisOpen ? "Завершён — анализ доступен до " + new Date(v.analysisExpiresAt).toLocaleString("ru-RU") : "Окно анализа закрыто")
          : v.status === "in_progress" ? "В процессе" : "Готов к прохождению";
        return '<article class="notice-card"><h3>' + escapeHtml(v.title) + '</h3><p>Заданий: ' + escapeHtml(v.questionCount) + '</p><p>' + escapeHtml(status) + '</p><p>После завершения результат и анализ доступны 72 часа. Сертификат останется доступен.</p><button class="button primary full-width" disabled>' + (data.referralVerified ? "Скоро будет доступно" : "Сначала пригласи участника") + '</button></article>';
      }).join("") || "<p>Опубликованных вариантов пока нет.</p>";
    } catch (error) {
      $("open-test-access-status").textContent = error.message;
      $("open-test-variants").innerHTML = "";
    }
  }

  $("open-tests-button")?.addEventListener("click", showOpenTests);
  $("open-tests-back")?.addEventListener("click", goHome);
  $("open-test-invite")?.addEventListener("click", async () => {
    const button = $("open-test-invite");
    button.disabled = true;
    $("open-test-invite-message").textContent = "Создаём персональную ссылку...";
    try {
      const data = await api("/api/open-tests/invite", { method: "POST", body: "{}" });
      if (data.inviteLink) {
        $("open-test-invite-link").href = data.inviteLink;
        $("open-test-invite-link").textContent = data.inviteLink;
        $("open-test-invite-link").classList.remove("hidden");
        $("open-test-invite-message").textContent = "Отправь эту ссылку одному человеку. После его вступления доступ откроется автоматически.";
      } else if (data.verified) {
        $("open-test-invite-message").textContent = "Приглашение уже подтверждено.";
      }
      await refresh();
    } catch (error) {
      $("open-test-invite-message").textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
})();