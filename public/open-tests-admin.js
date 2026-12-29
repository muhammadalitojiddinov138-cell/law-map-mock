async function loadOpenTestAdmin() {
  await Promise.all([loadOpenTestVariants(), checkOpenTestChannel(), loadOpenTestAttempts()]);
}

async function checkOpenTestChannel() {
  const target = document.getElementById("open-test-channel-status");
  if (!target) return;
  target.textContent = "Проверяем права бота...";
  try {
    const data = await api("/api/admin/open-tests/channel-check");
    target.textContent = (data.ok ? "✓ " : "⚠ ") + (data.channel || "@law_basicss") +
      " — " + (data.message || "") +
      (data.botStatus ? " Статус бота: " + data.botStatus + "." : "") +
      " Polling: " + (data.pollingStarted ? "запущен" : "не запущен") +
      (data.webhookConfigured ? ". Webhook: включён" : ". Webhook: выключен") +
      (data.pollingError ? ". Ошибка: " + data.pollingError : "") +
      (data.lastJoinRequestUpdateAt ? ". Последняя заявка на вступление: " + formatDate(data.lastJoinRequestUpdateAt) +
        " (" + (data.lastJoinRequestUpdate?.chatUsername || data.lastJoinRequestUpdate?.chatId || "канал") +
        ", invite link: " + (data.lastJoinRequestUpdate?.hasInviteLink ? "да" : "нет") + ")" :
        ". Заявок на вступление после запуска пока не получено.") +
      (data.lastChatMemberUpdateAt ? ". Событие chat_member: " + formatDate(data.lastChatMemberUpdateAt) : "");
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
      ' открытых) · Калибровка: ' + (v.calibratedItems || 0) + '/35 · ' + (v.enabled ? "Опубликован" : "Черновик") +
      '</p></div><div class="item-actions"><button class="button secondary" data-toggle-open-variant="' + escapeHtml(v.id) + '" data-enabled="' + (!v.enabled) + '">' +
      (v.enabled ? "Снять с публикации" : "Опубликовать") + '</button></div></article>'
    ).join("") || "<p>Варианты пока не добавлены.</p>";
  } catch (error) { target.textContent = error.message; }
}

async function loadOpenTestAttempts() {
  const target = document.getElementById("open-test-attempts-admin");
  if (!target) return;
  try {
    const rows = await api("/api/admin/open-tests/attempts");
    target.innerHTML = rows.map(row =>
      '<article class="data-item"><div><strong>' + escapeHtml(row.name || "Участник") +
      '</strong><p>' + escapeHtml(row.variantTitle) + ' · ' + escapeHtml(row.status) +
      '</p><p>Начало: ' + escapeHtml(formatDate(row.startedAt)) +
      ' · Завершение: ' + escapeHtml(formatDate(row.completedAt)) +
      '</p><p>Анализ: ' + (row.analysisOpen ? "доступен до " + escapeHtml(formatDate(row.analysisExpiresAt)) : row.completedAt ? "закрыт" : "ещё не завершён") +
      (row.result ? ' · ' + escapeHtml(row.result.score75) + '/75 · ' + escapeHtml(row.result.grade) + ' · θ = ' + escapeHtml(row.result.theta) + ' · ' + escapeHtml(row.result.totalCorrect) + '/' + escapeHtml(row.result.total) : '') +
      '</p>' + (row.certificateSerial ? '<p>Сертификат: ' + escapeHtml(row.certificateSerial) + '</p>' : '') +
      '</div></article>'
    ).join("") || "<p>Попыток пока нет.</p>";
  } catch (error) { target.textContent = error.message; }
}

document.getElementById("open-test-variants-admin")?.addEventListener("click", async event => {
  const button = event.target.closest("[data-toggle-open-variant]");
  if (!button) return;
  button.disabled = true;
  try {
    await api("/api/admin/open-tests/variants/" + encodeURIComponent(button.dataset.toggleOpenVariant), {
      method:"PATCH", body:JSON.stringify({ enabled:button.dataset.enabled === "true" })
    });
    await loadOpenTestVariants();
  } catch (error) { alert(error.message); }
  finally { button.disabled = false; }
});

document.getElementById("check-open-test-channel")?.addEventListener("click", checkOpenTestChannel);
document.getElementById("refresh-open-test-variants")?.addEventListener("click", loadOpenTestVariants);
document.getElementById("refresh-open-test-attempts")?.addEventListener("click", loadOpenTestAttempts);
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