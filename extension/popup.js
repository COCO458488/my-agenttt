// 거래소 사용 시간 기록 - Popup Script

document.addEventListener("DOMContentLoaded", () => {
  const app = document.getElementById("app");
  const idleTimeoutEl = document.getElementById("idleTimeout");
  const activeModeEl = document.getElementById("activeMode");
  const thresholdsEl = document.getElementById("thresholds");
  const autoExportDailyEl = document.getElementById("autoExportDaily");
  const saveSettingsBtn = document.getElementById("saveSettings");
  const resetSettingsBtn = document.getElementById("resetSettings");
  const saveNoteEl = document.getElementById("saveNote");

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

  let currentSettings = { ...DEFAULT_SETTINGS };
  let permLevel = "granted";

  function formatDuration(ms) {
    const totalSec = Math.max(0, Math.floor((ms || 0) / 1000));
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    const mm = String(m).padStart(2, "0");
    const ss = String(s).padStart(2, "0");
    return h > 0 ? `${h}시간 ${mm}분 ${ss}초` : `${m}분 ${ss}초`;
  }

  function applySettingsToForm(s) {
    if (idleTimeoutEl) idleTimeoutEl.value = s.idleTimeout ?? 60;
    if (activeModeEl) activeModeEl.value = s.activeMode || "activity";
    if (thresholdsEl) {
      thresholdsEl.value = Array.isArray(s.thresholds) ? s.thresholds.join(",") : String(s.thresholds || "15,30,60,90,120");
    }
    if (autoExportDailyEl) autoExportDailyEl.checked = !!s.autoExportDaily;
  }

  function getSuggestion(activeMin, session) {
    if (!session) return "거래소 탭을 열거나 [기록 시작]을 눌러 보세요.";
    if (session.paused) return "일시정지 중이에요. 다시 보려면 [재개]를 눌러 주세요.";
    if (activeMin < 15) return "가볍게 확인 중이에요.";
    if (activeMin < 30) return "적당히 보고 있어요.";
    if (activeMin < 60) return "적지 않게 보고 있어요. 잠깐 쉬어 볼까요?";
    if (activeMin < 120) return "꽤 오래 보고 있어요. 잠깐 멈추고 정리해 보세요.";
    return "장시간 접속 중이에요! 차트에서 한 발 물러나 쉬어 가세요.";
  }

  function sendMsg(msg, cb) {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        void chrome.runtime.lastError;
        if (cb) cb(res);
      });
    } catch (e) {
      if (cb) cb(null);
    }
  }

  function render() {
    chrome.storage.local.get(
      { session: null, today: { date: "", active: 0, open: 0, sessions: 0 } },
      (res) => {
        const session = res.session || null;
        const today = res.today || { date: "", active: 0, open: 0, sessions: 0 };
        const nowActiveMs = session ? (session.activeAccum || 0) : 0;
        const todayActiveMs = today.active || 0;
        const openMs = session ? session.openAccum || 0 : today.open || 0;
        const activeMin = nowActiveMs / 60000;

        const badgeClass = session ? (session.paused ? "pause" : "run") : "wait";
        const badgeText = session ? (session.paused ? "일시정지" : "기록 중") : "대기 중";
        const domainText = session ? `대상: ${session.domain}` : "대상: Bybit · Binance · Upbit · Bithumb · Korbit · OKX";

        const permClass = permLevel === "granted" ? "perm-yes" : "perm-no";
        const permLabel = permLevel === "granted" ? "허용됨" : `차단됨 (${permLevel})`;

        app.innerHTML = `
          <div class="header">
            <h1>거래소 시간 기록</h1>
            <span class="badge ${badgeClass}">${badgeText}</span>
          </div>
          <div class="domain">${domainText}</div>
          <div class="today">
            <div class="time-display">
              <span>오늘 총 활성시간</span>
              <span class="time-value">${formatDuration(todayActiveMs)}</span>
            </div>
          </div>
          <div class="suggestion">${getSuggestion(activeMin, session)}</div>
          <div class="perm-line">알림 권한: <span class="${permClass}">${permLabel}</span></div>
          <div class="btn-row" id="actionBtns"></div>
        `;

        const btns = document.getElementById("actionBtns");

        if (!session) {
          const startBtn = document.createElement("button");
          startBtn.textContent = "기록 시작";
          startBtn.onclick = () => sendMsg({ type: "start" }, render);
          btns.appendChild(startBtn);
        } else {
          const toggleBtn = document.createElement("button");
          toggleBtn.className = "secondary";
          if (!session.paused) {
            toggleBtn.textContent = "일시정지";
            toggleBtn.onclick = () => sendMsg({ type: "pause" }, render);
          } else {
            toggleBtn.textContent = "재개";
            toggleBtn.onclick = () => sendMsg({ type: "resume" }, render);
          }
          btns.appendChild(toggleBtn);

          const stopBtn = document.createElement("button");
          stopBtn.className = "danger";
          stopBtn.textContent = "종료";
          stopBtn.onclick = () => sendMsg({ type: "stop" }, render);
          btns.appendChild(stopBtn);
        }

        const testBtn = document.createElement("button");
        testBtn.className = "secondary";
        testBtn.textContent = "알림 테스트";
        testBtn.onclick = () => sendMsg({ type: "testNotification" });
        btns.appendChild(testBtn);

        const exportBtn = document.createElement("button");
        exportBtn.className = "secondary";
        exportBtn.textContent = "기록 내보내기";
        exportBtn.onclick = () => {
          sendMsg({ type: "exportToday" }, (r) => {
            if (!r || !r.ok || !r.data) return;
            const blob = new Blob([JSON.stringify(r.data, null, 2)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `거래소_시간기록_${r.data.date || "today"}.json`;
            a.click();
            URL.revokeObjectURL(url);
          });
        };
        btns.appendChild(exportBtn);
      }
    );
  }

  chrome.storage.local.get({ settings: DEFAULT_SETTINGS }, (res) => {
    currentSettings = { ...DEFAULT_SETTINGS, ...(res.settings || {}) };
    applySettingsToForm(currentSettings);
  });

  if (saveSettingsBtn) {
    saveSettingsBtn.onclick = () => {
      const next = {
        ...currentSettings,
        idleTimeout: Math.max(10, parseInt(idleTimeoutEl?.value, 10) || 60),
        activeMode: activeModeEl?.value || "activity",
        thresholds: (thresholdsEl?.value || "15,30,60,90,120")
          .split(",")
          .map((s) => parseInt(s.trim(), 10))
          .filter((n) => Number.isFinite(n) && n > 0),
        autoExportOnStop: !!autoExportOnStopEl?.checked,
        autoExportDaily: !!autoExportDailyEl?.checked,
        notifyOnStart: true,
        notifyOnThresholds: true,
        notifyOnStop: true
      };
      currentSettings = next;
      chrome.storage.local.set({ settings: next }, () => {
        if (saveNoteEl) saveNoteEl.textContent = "저장했어요!";
        render();
      });
    };
  }

  if (resetSettingsBtn) {
    resetSettingsBtn.onclick = () => {
      currentSettings = { ...DEFAULT_SETTINGS };
      applySettingsToForm(currentSettings);
      chrome.storage.local.set({ settings: currentSettings }, () => {
        if (saveNoteEl) saveNoteEl.textContent = "기본값으로 되돌렸어요!";
        render();
      });
    };
  }

  sendMsg({ type: "getNotificationLevel" }, (res) => {
    if (res && res.permission) permLevel = res.permission;
    render();
  });
  sendMsg({ type: "autoStart" }, () => render());
  render();

  setInterval(render, 1000);
});
