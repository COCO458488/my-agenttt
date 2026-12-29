// 거래소 사용 시간 기록 - Background Service Worker (MV3)

const DEFAULT_DOMAINS = [
  "bybit.com",
  "binance.com",
  "upbit.com",
  "bithumb.com",
  "korbit.co.kr",
  "okx.com"
];

const DEFAULT_SETTINGS = {
  idleTimeout: 60,
  activeMode: "activity",
  notifyOnStart: true,
  notifyOnThresholds: true,
  thresholds: [15, 30, 60, 90, 120],
  notifyOnIdle: true,
  idleNotifyTimeout: 300,
  notifyOnStop: true,
  autoExportDaily: false
};

// icon.png 파일이 없어도 MV3 알림이 정상 동작하도록 인라인 1x1 파란색 PNG data URL 사용
const FALLBACK_ICON_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

let domains = [...DEFAULT_DOMAINS];
let settings = { ...DEFAULT_SETTINGS };
let session = null;

function todayKeyKST() {
  const kst = new Date(Date.now() + 9 * 3600 * 1000);
  return kst.toISOString().slice(0, 10);
}

function normalizeThresholds(val) {
  if (Array.isArray(val)) {
    return val.map((n) => parseInt(n, 10)).filter((n) => Number.isFinite(n) && n > 0);
  }
  if (typeof val === "string") {
    return val.split(",").map((s) => parseInt(s.trim(), 10)).filter((n) => Number.isFinite(n) && n > 0);
  }
  return [...DEFAULT_SETTINGS.thresholds];
}

function mergeSettings(raw) {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  merged.idleTimeout = Math.max(10, parseInt(merged.idleTimeout, 10) || 60);
  merged.thresholds = normalizeThresholds(merged.thresholds);
  if (merged.thresholds.length === 0) merged.thresholds = [...DEFAULT_SETTINGS.thresholds];
  return merged;
}

function matchDomain(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return domains.some((d) => host === d || host.endsWith("." + d));
  } catch (e) {
    return false;
  }
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch (e) {
    return url || "";
  }
}

async function getToday() {
  const dateStr = todayKeyKST();
  const res = await chrome.storage.local.get({
    today: { date: dateStr, active: 0, open: 0, sessions: 0 }
  });
  const t = res.today || { date: dateStr, active: 0, open: 0, sessions: 0 };
  if (t.date !== dateStr) {
    const fresh = { date: dateStr, active: 0, open: 0, sessions: 0 };
    await chrome.storage.local.set({ today: fresh });
    return fresh;
  }
  return t;
}

async function saveSession() {
  await chrome.storage.local.set({ session: session || null });
}

async function saveToday() {
  if (!session) return;
  const dateStr = todayKeyKST();
  const t = await getToday();
  await chrome.storage.local.set({
    today: {
      date: dateStr,
      active: Math.max(0, session.activeAccum || 0),
      open: Math.max(0, session.openAccum || 0),
      sessions: t.sessions || session._sessions || 0
    }
  });
}

function showNotification(title, message) {
  if (!chrome.notifications || !chrome.notifications.create) return;
  chrome.notifications.getPermissionLevel((level) => {
    if (level !== "granted") return;
    chrome.notifications.create(
      "ext_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      {
        type: "basic",
        iconUrl: FALLBACK_ICON_DATA_URL,
        title: title,
        message: message,
        priority: 2
      },
      () => {
        // runtime.lastError 무시 (콘솔 경고 방지)
        void chrome.runtime.lastError;
      }
    );
  });
}

const THRESHOLD_MESSAGES = {
  15: { title: "잠깐 둘러보기", message: "벌써 15분이나 살펴보셨네요! 차트 흐름이 느껴지실 거예요." },
  30: { title: "흐름을 타는 중", message: "30분째 지켜보고 계시군요. 슬슬 패턴이 보일 시점이에요." },
  60: { title: "1시간째 집중!", message: "벌써 1시간이나 살피고 계시다니, 집중력이 대단하세요! 잠깐 목 좀 풀어볼까요?" },
  90: { title: "이제 살짝 쉬어볼까요?", message: "90분째 보고 계시는군요. 눈도 좀 쉬게 하고 어깨도 돌려주세요." },
  120: { title: "2시간! 이젠 움직여야죠", message: "2시간이나 지켜보셨어요! 잠깐 일어나서 물 한 잔 마시고 몸 좀 풀어주세요." }
};

function checkThresholds() {
  if (!session || !settings.notifyOnThresholds) return;
  const activeMin = (session.activeAccum || 0) / 60000;
  if (!session._notifiedThresholds) session._notifiedThresholds = {};
  for (const th of settings.thresholds) {
    if (activeMin >= th && !session._notifiedThresholds[th]) {
      session._notifiedThresholds[th] = true;
      const msg = THRESHOLD_MESSAGES[th] || { title: "거래소 시간 알림", message: `오늘 활성 시간 ${th}분에 도달했어요.` };
      showNotification(msg.title, msg.message);
    }
  }
}

function ensureTickAlarm() {
  chrome.alarms.create("extsession_tick", { periodInMinutes: 0.5 });
}

function stopTickAlarm() {
  chrome.alarms.clear("extsession_tick");
}

function getNextMidnightMs() {
  const now = new Date();
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  next.setHours(0, 0, 0, 0);
  return next.getTime();
}

function scheduleMidnightExport() {
  chrome.alarms.create("extsession_midnight", { when: getNextMidnightMs() });
}

async function restoreSession() {
  const res = await chrome.storage.local.get({ session: null, today: null, settings: DEFAULT_SETTINGS, domains: DEFAULT_DOMAINS });
  settings = mergeSettings(res.settings);
  domains = Array.isArray(res.domains) && res.domains.length > 0 ? res.domains : [...DEFAULT_DOMAINS];
  const s = res.session;
  if (s && s.tabId) {
    try {
      const tab = await chrome.tabs.get(s.tabId);
      if (tab && tab.url && matchDomain(tab.url)) {
        session = s;
        session.lastEventTime = Date.now();
        ensureTickAlarm();
        return;
      }
    } catch (e) {
      // 탭이 이미 닫힘
    }
    session = null;
    await saveSession();
  }
}

async function startSession(tabId, url) {
  if (!url || !matchDomain(url)) return;
  if (session && session.tabId === tabId) return;
  const nowMs = Date.now();
  const t = await getToday();
  const newSessions = (t.sessions || 0) + 1;

  session = {
    tabId,
    domain: hostnameOf(url),
    url,
    openStart: nowMs,
    openAccum: t.open || 0,
    activeAccum: t.active || 0,
    lastActivityMs: nowMs,
    lastEventTime: nowMs,
    visible: true,
    winFocused: true,
    paused: false,
    idle: false,
    _sessions: newSessions,
    _notifiedThresholds: {}
  };

  await chrome.storage.local.set({
    today: { date: t.date, active: t.active || 0, open: t.open || 0, sessions: newSessions }
  });
  await saveSession();
  ensureTickAlarm();

  if (settings.notifyOnStart) {
    showNotification("커넥티드!", `${session.domain} 접속하셨네요! 시간 기록 시작할게요.`);
  }
}

async function pauseSession() {
  if (!session) return;
  await advanceTime();
  session.paused = true;
  await saveSession();
  await saveToday();
  showNotification("잠시 쉬어가시나요?", `${session.domain} 기록 잠시 멈췄어요.`);
}

async function resumeSession() {
  if (!session) return;
  session.paused = false;
  session.lastEventTime = Date.now();
  session.lastActivityMs = Date.now();
  await saveSession();
  ensureTickAlarm();
  showNotification("다시 돌아오셨군요!", `${session.domain} 기록 재개할게요.`);
}

async function exportDataObject(data) {
  if (!data) return;
  try {
    const jsonStr = JSON.stringify(data, null, 2);
    const dataUrl = "data:application/json;charset=utf-8," + encodeURIComponent(jsonStr);
    await chrome.downloads.download({
      url: dataUrl,
      filename: `거래소_시간기록_${data.date}.json`,
      saveAs: false
    });
  } catch (e) {
    // 다운로드 실패 무시
  }
}

async function stopSession() {
  if (!session) return;
  await advanceTime();
  const a = session.activeAccum || 0;
  const domainName = session.domain;
  const t = await getToday();
  const exportObj = {
    date: t.date,
    domain: domainName,
    activeMs: session.activeAccum,
    openMs: session.openAccum,
    sessions: t.sessions,
    settings
  };

  session = null;
  stopTickAlarm();
  await saveSession();
  await chrome.storage.local.set({ today: { ...t, active: exportObj.activeMs, open: exportObj.openMs } });

  if (settings.notifyOnStop) {
    showNotification("수고하셨어요!", `오늘 총 ${Math.round(a / 60000)}분 기록하셨어요. 수고하셨어요!`);
  }
}

async function advanceTime() {
  if (!session || session.paused) return;
  const nowMs = Date.now();
  const dt = nowMs - (session.lastEventTime || nowMs);
  if (dt > 0 && dt < 10 * 60 * 1000) {
    session.openAccum = (session.openAccum || 0) + dt;
    const idleMs = settings.idleTimeout * 1000;
    const isActiveByMode =
      settings.activeMode === "visibility"
        ? session.visible
        : session.visible && nowMs - (session.lastActivityMs || 0) <= idleMs;
    if (isActiveByMode && !session.idle) {
      session.activeAccum = (session.activeAccum || 0) + dt;
    } else if (!isActiveByMode) {
      session.idle = true;
    }
  }
  session.lastEventTime = nowMs;
  checkThresholds();
}

async function autoStartIfPossible() {
  if (session) return;
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeTab = tabs && tabs[0];
  if (activeTab && activeTab.url && matchDomain(activeTab.url)) {
    await startSession(activeTab.id, activeTab.url);
  }
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "extsession_tick") {
    await restoreSession();
    if (!session || session.paused) {
      stopTickAlarm();
      return;
    }
    await advanceTime();
    await saveSession();
    await saveToday();
  } else if (alarm.name === "extsession_midnight") {
    const t = await getToday();
    if (settings.autoExportDaily && (t.active > 0 || t.open > 0)) {
      await exportDataObject({ date: t.date, today: t, settings });
    }
    if (settings.autoExportDaily) scheduleMidnightExport();
  }
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (!tab || !tab.url) return;
  if (matchDomain(tab.url) && !session) {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs[0] && tabs[0].id === tabId) {
      await startSession(tabId, tab.url);
    }
  } else if (session && session.tabId === tabId) {
    if (!matchDomain(tab.url)) {
      await stopSession();
    } else {
      session.domain = hostnameOf(tab.url);
      session.url = tab.url;
      await saveSession();
    }
  }
});

chrome.tabs.onActivated.addListener(async () => {
  if (!session) {
    await autoStartIfPossible();
    return;
  }
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeTab = tabs && tabs[0];
  if (activeTab) {
    session.visible = activeTab.id === session.tabId;
    await saveSession();
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  (async () => {
    if (!session) await restoreSession();

    if (msg.type === "start") {
      await autoStartIfPossible();
      sendResponse({ ok: true, started: !!session });
    } else if (msg.type === "pause") {
      await pauseSession();
      sendResponse({ ok: true });
    } else if (msg.type === "resume") {
      await resumeSession();
      sendResponse({ ok: true });
    } else if (msg.type === "stop") {
      await stopSession();
      sendResponse({ ok: true });
    } else if (msg.type === "activity") {
      if (session && !session.paused) {
        const nowMs = Date.now();
        session.visible = true;
        session.idle = false;
        const prev = session.lastActivityMs || nowMs;
        const delta = nowMs - prev;
        if (delta > 0 && delta < 10000) {
          session.activeAccum = (session.activeAccum || 0) + delta;
          session.openAccum = (session.openAccum || 0) + delta;
        }
        session.lastActivityMs = nowMs;
        session.lastEventTime = nowMs;
        checkThresholds();
        await saveSession();
        await saveToday();
      }
      sendResponse({ ok: true });
    } else if (msg.type === "idle") {
      if (session) {
        session.idle = true;
        await saveSession();
      }
      sendResponse({ ok: true });
    } else if (msg.type === "autoStart") {
      await autoStartIfPossible();
      sendResponse({ ok: true, hasSession: !!session });
    } else if (msg.type === "exportToday") {
      await advanceTime();
      const t = await getToday();
      sendResponse({
        ok: true,
        data: {
          date: t.date,
          domain: session ? session.domain : null,
          activeMs: session ? session.activeAccum : t.active,
          openMs: session ? session.openAccum : t.open,
          sessions: t.sessions,
          settings
        }
      });
    } else if (msg.type === "testNotification") {
      showNotification("거래소 시간 기록 (테스트)", "팝업 알림이 정상적으로 작동해요!");
      sendResponse({ ok: true });
    } else if (msg.type === "getNotificationLevel") {
      if (chrome.notifications && chrome.notifications.getPermissionLevel) {
        chrome.notifications.getPermissionLevel((level) => {
          sendResponse({ ok: true, permission: level || "granted" });
        });
      } else {
        sendResponse({ ok: true, permission: "denied" });
      }
    } else {
      sendResponse({ ok: false });
    }
  })();

  return true;
});

chrome.storage.onChanged.addListener((changes, namespace) => {
  if (namespace === "local") {
    if (changes.settings) {
      settings = mergeSettings(changes.settings.newValue);
      if (settings.autoExportDaily) scheduleMidnightExport();
      else chrome.alarms.clear("extsession_midnight");
    }
    if (changes.domains) {
      domains = Array.isArray(changes.domains.newValue) ? changes.domains.newValue : [...DEFAULT_DOMAINS];
    }
  }
});

chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.local.get({ domains: null, settings: null });
  if (!cur.domains) await chrome.storage.local.set({ domains: DEFAULT_DOMAINS });
  if (!cur.settings) await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
  await restoreSession();
});

restoreSession().then(() => {
  if (settings.autoExportDaily) scheduleMidnightExport();
  autoStartIfPossible();
});
