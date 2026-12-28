// 콘텐츠 스크립트: 거래소 페이지에서 가시성·활성을 배경으로 알림
let tabId = null;
let active = false;
let lastActivity = 0;
let idleTimer = null;
let visTimer = null;
let timer = null;
let settings = { idleTimeout: 60, activeMode: "activity" };
const ACTIVITY_THROTTLE = 1000;   // 활동 메시지 주기 1초 (실시간 변동용)

async function loadSettings() {
  const s = await chrome.storage.local.get({ settings: { idleTimeout: 60, activeMode: "activity" } });
  settings = s.settings || DEFAULT_SETTINGS();
}

function DEFAULT_SETTINGS() {
  return { idleTimeout: 60, activeMode: "activity" };
}

function send(msg) {
  if (chrome.runtime && chrome.runtime.sendMessage) {
    chrome.runtime.sendMessage(msg, () => {});
  }
}

function becomeActive(ts) {
  if (active) return;
  active = true;
  send({ type: "activity", tabId, ts: ts || Date.now() });
  if (timer) clearInterval(timer);
  if (visTimer) clearInterval(visTimer);
  // 활동 모드에 따라 주기적 활성 유지 메시지
  if (settings.activeMode === "visibility") {
    visTimer = setInterval(() => {
      if (active && document.visibilityState === "visible") {
        send({ type: "activity", tabId, ts: Date.now() });
      } else {
        becomeInactive();
      }
    }, ACTIVITY_THROTTLE);
  } else {
    // 활동 모드: 1초마다 활동 보고(실시간 변동) + 무활동이면 idle
    idleTimer = setTimeout(() => {
      if (active && document.visibilityState === "visible" && (Date.now() - lastActivity > settings.idleTimeout * 1000)) {
        becomeInactive();
      }
    }, settings.idleTimeout * 1000);
    timer = setInterval(() => {
      if (active && document.visibilityState === "visible") {
        send({ type: "activity", tabId, ts: Date.now() });
        lastActivity = Date.now();
      } else {
        becomeInactive();
      }
    }, ACTIVITY_THROTTLE);
  }
}

function becomeInactive() {
  if (!active) return;
  active = false;
  if (timer) clearInterval(timer);
  if (idleTimer) clearTimeout(idleTimer);
  send({ type: "idle", tabId });
}

function onActivity() {
  lastActivity = Date.now();
  if (document.visibilityState === "visible") {
    becomeActive(lastActivity);
  } else {
    becomeInactive();
  }
}

function onVis() {
  const v = document.visibilityState === "visible";
  if (v && !active) {
    becomeActive(lastActivity || Date.now());
  } else if (!v && active) {
    becomeInactive();
  }
}

document.addEventListener("visibilitychange", onVis);
document.addEventListener("mousemove", onActivity, { passive: true });
document.addEventListener("scroll", onActivity, { passive: true });
document.addEventListener("keydown", onActivity, { passive: true });
document.addEventListener("click", onActivity, { passive: true });

// 백그라운드 init 응답 및 설정 읽기
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg && msg.type === "askVis") {
    onVis();
  }
  if (sender.tab && sender.tab.url) {
    tabId = sender.tab.id;
    onVis();
  }
});

// 시작 시 설정 로드
loadSettings();
// 설정 변경 알림 시 다시 로드
chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace === "local" && changes.settings) {
    settings = changes.settings.newValue || DEFAULT_SETTINGS();
  }
});
