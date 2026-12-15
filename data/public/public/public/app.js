
const tg = window.Telegram?.WebApp;

if (tg) {
  tg.ready();
  tg.expand();
}

const screens = [
  "home-screen",
  "registration-screen",
  "exam-screen",
  "result-screen"
];

function showScreen(id) {
  screens.forEach(screen => {
    document.getElementById(screen).classList.add("hidden");
  });

  document.getElementById(id).classList.remove("hidden");
}

async function loadConfig() {
  try {
    const response = await fetch("/api/config");

    if (!response.ok) {
      throw new Error("Не удалось загрузить настройки");
    }

    return await response.json();
  } catch (error) {
    console.error(error);
    return null;
  }
}

document.getElementById("start-button").addEventListener("click", () => {
  showScreen("registration-screen");
});

document.getElementById("back-button").addEventListener("click", () => {
  showScreen("home-screen");
});

document.getElementById("continue-button").addEventListener("click", async () => {
  const name = document.getElementById("participant-name").value.trim();
  const contact = document.getElementById("participant-contact").value.trim();

  if (name.length < 3) {
    alert("Введите имя и фамилию.");
    return;
  }

  if (!contact) {
    alert("Введите контакт для связи.");
    return;
  }

  const config = await loadConfig();

  if (!config) {
    alert("Не удалось подключиться к серверу.");
    return;
  }

  alert("Регистрация принята. Экзаменационный модуль подключим следующим этапом.");
});

document.getElementById("home-button").addEventListener("click", () => {
  showScreen("home-screen");
});

loadConfig();
