// 확장 기본 설정: 허용할 거래소 도메인 (요청: 기본 거래소 도메인 포함 제외 → 그대로 유지)
const DEFAULT_DOMAINS = [
  "bybit.com",
  "binance.com",
  "upbit.com",
  "bithumb.com",
  "korbit.co.kr",
  "okx.com",
  "btc-e.com",
  "poloniex.com"
];

// 기본 설정
const DEFAULT_SETTINGS = {
  idleTimeout: 60,            // 무활동 판정 시간(초)
  activeMode: "activity",     // "activity"(활동 필요) | "visibility"(가시성만으로 활성 인정)
  notifyOnStart: true,
  notifyOnThresholds: true,
  thresholds: [15, 30, 60, 90, 120], // 분 단위 알림 기준
  notifyOnIdle: true,
  idleNotifyTimeout: 5 * 60,  // 분
  notifyOnStop: true,
  autoExportOnStop: true,     // 세션 종료 시 자동 내보내기
  autoExportDaily: true       // 매일 자정 자동 내보내기
};

const NOTIFICATION_TITLE = "거래소 시간 기록";

// 상태
let domains = DEFAULT_DOMAINS;
let settings = { ...DEFAULT_SETTINGS };
let session = null;
let today = null;
let tickTimerId = null;
let sessionCountToday = 0;
let notificationPermission = "default";
const now = Date.now;

// ---------- 포트 연결 처리 ----------
chrome.runtime.onConnect.addListener((port) => {
  port.onMessage.addListener((msg) => {
    // 포트에서 오는 메시지 처리 (필요한 경우)
    if (msg && msg.type) {
      // 기존 메시지 처리 로직과 연동 가능
    }
  });
  port.onDisconnect.addListener(() => {
    // 연결 종료 시 정리
  });
});

// ---------- 저장/복원 ----------
function storageKey(k) { return "extsession_" + k; }

function saveSession() {
  if (!session) { chrome.storage.local.set({ session: null }); return; }
  chrome.storage.local.set({
    session: {
      tabId: session.tabId,
      domain: session.domain,
      openStart: session.openStart,
      openAccum: session.openAccum,
      activeAccum: session.activeAccum,
      paused: session.paused,
      hidden: session.hidden,
      winFocused: session.winFocused,
      lastActivity: session.lastActivity,
      lastEventTime: session.lastEventTime,
      idle: session.idle,
      _sessions: session._sessions
    }
  });
}

async function saveToday() {
  if (!session) return;
  const todayStr = new Date().toISOString().slice(0, 10);
  const t = await chrome.storage.local.get({ today: { date: todayStr, active: 0, open: 0, sessions: 0 } });
  await chrome.storage.local.set({
    today: {
      date: todayStr,
      active: session.activeAccum || 0,
      open: session.openAccum || 0,
      sessions: t.today.sessions || 0
    }
  });
}

async function getToday() {
  const todayStr = new Date().toISOString().slice(0, 10);
  const t = await chrome.storage.local.get({ today: { date: todayStr, active: 0, open: 0, sessions: 0 } });
  if (t.today.date !== todayStr) {
    await chrome.storage.local.set({ today: { date: todayStr, active: 0, open: 0, sessions: 0 } });
    return { date: todayStr, active: 0, open: 0, sessions: 0 };
  }
  return t.today;
}

async function restoreSession() {
  const { s, t } = await chrome.storage.local.get({ session: null, today: null });
  if (s && s.tabId) {
    try {
      const tab = await chrome.tabs.get(s.tabId);
      if (tab && tab.url && !tab.closed && matchDomain(tab.url)) {
        session = s;
        sessionCountToday = s._sessions || 0;
        today = t && t.today.date === new Date().toISOString().slice(0, 10) ? t.today : await getToday();
        startTick();
        if (settings.notifyOnStart) showNotification("기록 재개", `거래소 "${session.domain}" 기록을 재개했어요.`);
      } else {
        await chrome.storage.local.set({ session: null });
      }
    } catch (e) {
      await chrome.storage.local.set({ session: null });
    }
  } else {
    today = await getToday();
  }
}

// ---------- 도메인 ----------
function matchDomain(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    return domains.some(d => host === d || host.endsWith("." + d));
  } catch (e) { return false; }
}

// ---------- 틱 ----------
function startTick() {
  if (tickTimerId) return;
  tickTimerId = chrome.alarms.create("extsession_tick", { periodInMinutes: 0.25 });
}
function stopTick() {
  if (tickTimerId) {
    chrome.alarms.clear(tickTimerId);
    tickTimerId = null;
  }
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name !== "extsession_tick") return;
  const nowMs = now();
  if (session && !session.paused) {
    const e = nowMs - session.lastEventTime;
    if (e > 0) session.openAccum += e;
    session.lastEventTime = nowMs;
    // 유휴 판정: 설정에 따라 active 판정
    const idleMs = settings.idleTimeout * 1000;
    if (settings.activeMode === "activity") {
      // 활동 필요: 마지막 활동 후 idleMs 지나면 유휴
      if (session.visible && session.lastActivityMs && (nowMs - session.lastActivityMs) > idleMs) {
        session.idle = true;
      }
    } else {
      // visibility 모드: 가시성만 있으면 활성(활동은 보조), 유휴는 가시성+무활동?
      // 가시성만 있으면 활성 유지, 다만 무활동 오래 가면 알림용 idle 플래그
      if (session.visible && session.lastActivityMs && (nowMs - session.lastActivityMs) > idleMs) {
        session.idle = true;
      }
      if (!session.visible) session.idle = true;
    }
    saveToday();
    // 임계치 알림
    if (settings.notifyOnThresholds) {
      const activeMin = (session.activeAccum / 60000);
      for (const th of settings.thresholds) {
        if (activeMin >= th && !session._notifiedThresholds) session._notifiedThresholds = {};
        if (activeMin >= th && !session._notifiedThresholds[th]) {
          session._notifiedThresholds[th] = true;
          showNotification("기록 알림", `오늘 활성 시간 ${Math.round(activeMin)}분에 도달했어요.`);
        }
      }
    }
  } else {
    stopTick();
  }
  saveToday();
});

// ---------- 세션 ----------
async function startSession(tabId, domain, incrementSessions = true) {
  if (session) return;
  const m = matchDomain(domain);
  if (!m) return;
  if (incrementSessions) {
    const todayStr = new Date().toISOString().slice(0, 10);
    const t = await chrome.storage.local.get({ today: { date: todayStr, active: 0, open: 0, sessions: 0 } });
    sessionCountToday = (t.today.sessions || 0) + 1;
  }
  session = {
    tabId, domain: domain, openStart: now(), openAccum: 0,
    activeAccum: 0, lastActivity: now(), lastEventTime: now(),
    visible: false, hidden: false, winFocused: true, paused: false, idle: false,
    _sessions: sessionCountToday
  };
  saveSession();
  saveToday();
  if (settings.notifyOnStart) showNotification("기록 시작", `거래소 "${domain}"에서 기록을 시작했어요.`);
}

function pauseSession() {
  if (!session) return;
  session.paused = true;
  saveSession();
  saveToday();
  showNotification("기록 일시정지", `거래소 "${session.domain}" 기록을 잠시 멈췄어요.`);
}

function resumeSession() {
  if (!session) return;
  session.paused = false;
  session.lastEventTime = now();
  saveSession();
  saveToday();
  showNotification("기록 재개", `거래소 "${session.domain}" 기록을 다시 시작했어요.`);
}

function stopSession() {
  if (!session) return;
  const a = session.activeAccum;
  const data = session._sessions ? {
    date: new Date().toISOString().slice(0, 10),
    session: {
      tabId: session.tabId,
      domain: session.domain,
      openStart: new Date(session.openStart).toISOString(),
      openAccum: session.openAccum,
      activeAccum: session.activeAccum,
      paused: session.paused,
      hidden: session.hidden,
      winFocused: session.winFocused,
      lastActivity: session.lastActivity ? new Date(session.lastActivity).toISOString() : null,
      lastEventTime: new Date(session.lastEventTime).toISOString(),
      idle: session.idle,
      sessions: session._sessions || 0
    },
    today: null,
    settings
  } : null;
  session = null;
  saveSession();
  saveToday();
  if (settings.autoExportOnStop && data) {
    exportAndDownload(data);
  }
  if (settings.notifyOnStop && a > 0) {
    showNotification("기록 종료", `오늘 활성 시간 ${Math.round(a/60000)}분을 기록했어요.`);
  }
}

// ---------- 알림 ----------
async function requestNotificationPermission() {
  if (notificationPermission !== "default") return notificationPermission;
  if (!chrome.notifications || !chrome.notifications.requestPermission) {
    notificationPermission = "denied";
    return notificationPermission;
  }
  try {
    const perm = await chrome.notifications.requestPermission();
    notificationPermission = perm;
    return perm;
  } catch (e) {
    notificationPermission = "denied";
    return notificationPermission;
  }
}

function showNotification(title, message, icon) {
  if (notificationPermission !== "granted") return;
  if (!chrome.notifications || !chrome.notifications.create) return;
  chrome.notifications.create({
    type: "basic",
    iconUrl: icon || chrome.runtime.getURL("icon.png") || "",
    title: title,
    message: message,
    priority: 2
  });
}

// ---------- 자동 시작 ----------
async function autoStartIfPossible() {
  if (session) return;
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab && activeTab.url && matchDomain(activeTab.url)) {
    await startSession(activeTab.id, activeTab.url);
  }
}

// ---------- 내보내기 ----------
async function exportToday() {
  if (!session) return null;
  const todayStr = new Date().toISOString().slice(0, 10);
  const t = await chrome.storage.local.get({ today: { date: todayStr, active: 0, open: 0, sessions: 0 } });
  return {
    date: todayStr,
    session: {
      tabId: session.tabId,
      domain: session.domain,
      openStart: new Date(session.openStart).toISOString(),
      openAccum: session.openAccum,
      activeAccum: session.activeAccum,
      paused: session.paused,
      hidden: session.hidden,
      winFocused: session.winFocused,
      lastActivity: session.lastActivity ? new Date(session.lastActivity).toISOString() : null,
      lastEventTime: new Date(session.lastEventTime).toISOString(),
      idle: session.idle,
      sessions: session._sessions || 0
    },
    today: {
      date: t.today.date,
      active: t.today.active,
      open: t.today.open,
      sessions: t.today.sessions
    },
    settings
  };
}

async function exportAndDownload(data) {
  if (!data) return;
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = self.URL.createObjectURL(blob);
  const filename = `거래소_시간기록_${data.date}.json`;
  try {
    await chrome.downloads.download({
      url: url,
      filename: filename,
      saveAs: false
    });
  } catch (e) {
    // 다운로드 실패 시 조용히 넘김
  }
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------- 매일 자정 자동 내보내기 ----------
let midnightAlarmId = null;

function getNextMidnight() {
  const now = new Date();
  const midnight = new Date(now);
  midnight.setDate(midnight.getDate() + 1);
  midnight.setHours(0, 0, 0, 0);
  return midnight.getTime();
}

async function scheduleMidnightExport() {
  if (midnightAlarmId) {
    chrome.alarms.clear(midnightAlarmId);
  }
  const next = getNextMidnight();
  midnightAlarmId = chrome.alarms.create("extsession_midnight", { when: next });
}

async function onMidnightExport() {
  // 전날 기록 내보내기
  const todayStr = new Date().toISOString().slice(0, 10);
  const t = await chrome.storage.local.get({ today: { date: "", active: 0, open: 0, sessions: 0 } });
  if (t.today && (t.today.active > 0 || t.today.open > 0 || t.today.sessions > 0)) {
    const data = {
      date: t.today.date,
      session: null,
      today: {
        date: t.today.date,
        active: t.today.active,
        open: t.today.open,
        sessions: t.today.sessions
      },
      settings
    };
    await exportAndDownload(data);
  }
  // 오늘 기록 초기화 및 세션 카운트 리셋
  const newToday = await getToday();
  today = newToday;
  sessionCountToday = 0;
  if (session) {
    session._sessions = 0;
  }
  await chrome.storage.local.set({ today: newToday });
  // 다음 자정 예약
  scheduleMidnightExport();
}

// ---------- 탭/창 변화 ----------
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!tab || !tab.url) return;
  const m = matchDomain(tab.url);
  if (m && !session) {
    const active = await chrome.tabs.query({ active: true, currentWindow: true });
    if (active[0] && active[0].id === tabId) {
      const win = await chrome.windows.getCurrent();
      if (win.focused) {
        await startSession(tabId, tab.url);
        chrome.tabs.sendMessage(tabId, { type: "askVis" });
      }
    }
  }
  if (session && session.tabId === tabId) {
    if (!m) {
      stopSession();
    } else {
      session.domain = tab.url;
    }
  }
});

chrome.tabs.onActivated.addListener(async (act) => {
  if (session) {
    const win = await chrome.windows.getCurrent();
    session.winFocused = !!(win && win.tabs && win.tabs.some(t => t.id === session.tabId) && win.focused);
    return;
  }
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (activeTab && activeTab.url && matchDomain(activeTab.url)) {
    await startSession(activeTab.id, activeTab.url);
  }
});

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    if (session) session.winFocused = false;
    return;
  }
  if (session) {
    const w = await chrome.windows.get(windowId, { populate: true });
    session.winFocused = !!(w && w.tabs && w.tabs.some(t => t.id === session.tabId) && w.focused);
  }
});

// 콘텐츠에게 설정 전달 (콘텐츠가 storage에서 읽지만, 갱신 시 알림)
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;
  if (msg.type === "start") {
    startSession(msg.tabId, msg.domain);
    sendResponse({ ok: true });
  } else if (msg.type === "pause") {
    pauseSession();
    sendResponse({ ok: true });
  } else if (msg.type === "resume") {
    resumeSession();
    sendResponse({ ok: true });
  } else if (msg.type === "stop") {
    stopSession();
    sendResponse({ ok: true });
  } else if (msg.type === "vis") {
    if (session) session.visible = msg.visible;
  } else if (msg.type === "activity") {
    if (session && !session.paused) {
      const nowMs = now();
      const ts = msg.ts || nowMs;
      const delta = ts - session.lastActivityMs;
      if (delta > 0 && session.lastActivityMs) session.activeAccum += delta;
      session.lastActivityMs = ts;
      session.lastEventTime = nowMs;
      session.idle = false;
      saveToday();
      // 임계치 알림
      if (settings.notifyOnThresholds) {
        const activeMin = (session.activeAccum / 60000);
        for (const th of settings.thresholds) {
          if (activeMin >= th && !session._notifiedThresholds) session._notifiedThresholds = {};
          if (activeMin >= th && !session._notifiedThresholds[th]) {
            session._notifiedThresholds[th] = true;
            showNotification("기록 알림", `오늘 활성 시간 ${Math.round(activeMin)}분에 도달했어요.`);
          }
        }
      }
    }
  } else if (msg.type === "idle") {
    if (session) {
      session.lastActivityMs = 0;
      session.idle = true;
      saveToday();
      if (settings.notifyOnIdle) {
        const idleMin = Math.round((Date.now() - session.lastActivityMs) / 60000);
        if (idleMin >= settings.idleNotifyTimeout / 60) {
          showNotification("기록 알림", `활동이 ${Math.round(idleMin)}분째 없어요.`);
        }
      }
    }
  } else if (msg.type === "getSettings") {
    sendResponse({ settings });
  } else if (msg.type === "exportToday") {
    exportToday().then(d => sendResponse({ ok: true, data: d }));
    return true; // 비동기 응답
  } else if (msg.type === "requestNotificationPermission") {
    requestNotificationPermission().then(p => sendResponse({ ok: true, permission: p }));
    return true;
  } else if (msg.type === "autoStart") {
    autoStartIfPossible().then(() => sendResponse({ ok: true }));
    return true;
  }
});

// 서비스 워커 시작 시 복원
async function onServiceWorkerStart() {
  // 설정 불러오기
  const s = await chrome.storage.local.get({ settings: DEFAULT_SETTINGS });
  settings = s.settings || DEFAULT_SETTINGS;
  await restoreSession();
  // 오늘이 없거나 세션이 없으면 오늘 기록 가져오기
  if (!today) today = await getToday();
  // 자동 시작 시도
  await autoStartIfPossible();
  // 매일 자정 자동 내보내기 예약 (설정 켜져 있으면)
  if (settings.autoExportDaily) {
    scheduleMidnightExport();
  }
}

// 서비스 워커 시작·이벤트에서 복원
onServiceWorkerStart();
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.set({ domains: DEFAULT_DOMAINS });
  await restoreSession();
});

// 설정 변경 시 배경에도 반영
chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace === "local") {
    if (changes.settings) {
      settings = changes.settings.newValue || DEFAULT_SETTINGS;
      // 매일 자정 자동 내보내기 설정이 켜지면 예약, 꺼지면 취소
      if (settings.autoExportDaily && !midnightAlarmId) {
        scheduleMidnightExport();
      } else if (!settings.autoExportDaily && midnightAlarmId) {
        chrome.alarms.clear(midnightAlarmId);
        midnightAlarmId = null;
      }
    }
    if (changes.domains) {
      domains = changes.domains.newValue || DEFAULT_DOMAINS;
    }
  }
});
