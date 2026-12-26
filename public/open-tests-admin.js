async function loadOpenTestAdmin() {
  await Promise.all([loadOpenTestVariants(), checkOpenTestChannel()]);
}

async function checkOpenTestChannel() {
  const target = document.getElementById("open-test-channel-status");
  if (!target) return;
  target.textContent = "Проверяем права бота...";
  try {
    const data = await api("/api/admin/open-tests/channel-check");
    target.textContent = (data.ok ? "✓ " : "⚠ ") + (data.channel || "@law_basicss") +
      " — " + (data.message || "") +
      (data.botStatus ? " Статус: " + data.botStatus + "." : "");
  } catch (error) {
    target.textContent = error.message;
  }
}

async function loadOpenTestVariants() {
  const target = document.getElementById("open-test-variants-admin");
  if (!target) return;
  try {
    const variants = await api("/api/admin/open-tests/variants");
    target.innerHTML = variants.map(v =>
      '<article class="data-item"><div><strong>' + escapeHtml(v.title) +
      '</strong><p>' + escapeHtml(v.id) + ' · ' + v.questionCount +
      ' вопросов (' + v.testCount + ' тестовых, ' + v.openCount +
      ' открытых) · ' + (v.enabled ? "Опубликован" : "Черновик") +
      '</p></div></article>'
    ).join("") || "<p>Варианты пока не добавлены.</p>";
  } catch (error) {
    target.textContent = error.message;
  }
}

document.getElementById("check-open-test-channel")?.addEventListener("click", checkOpenTestChannel);
document.getElementById("refresh-open-test-variants")?.addEventListener("click", loadOpenTestVariants);
document.getElementById("save-open-test-variant")?.addEventListener("click", async () => {
  const message = document.getElementById("open-test-save-message");
  const title = document.getElementById("open-test-json-title").value.trim();
  const id = document.getElementById("open-test-json-id").value.trim();
  const raw = document.getElementById("open-test-json").value;
  let questions;
  try {
    questions = JSON.parse(raw);
  } catch {
    message.textContent = "JSON заполнен с ошибкой.";
    return;
  }
  message.textContent = "Проверяем и сохраняем...";
  try {
    const data = await api("/api/admin/open-tests/variants", {
      method: "POST",
      body: JSON.stringify({ title, id: id || undefined, questions, enabled: document.getElementById("open-test-enabled").checked })
    });
    message.textContent = "Вариант сохранён: " + data.title + ". Вопросов: " + data.questionCount + ".";
    await loadOpenTestVariants();
  } catch (error) {
    message.textContent = error.message;
  }
});