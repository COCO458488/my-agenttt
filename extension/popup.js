// 팝업 스크립트
document.addEventListener("DOMContentLoaded", () => {
  let settings;
  let notificationPermission = "default";
  const app = document.getElementById("app");
  const idleTimeoutEl = document.getElementById("idleTimeout");
  const activeModeEl = document.getElementById("activeMode");
  const thresholdsEl = document.getElementById("thresholds");
  const autoExportOnStopEl = document.getElementById("autoExportOnStop");
  const autoExportDailyEl = document.getElementById("autoExportDaily");
  const saveSettingsBtn = document.getElementById("saveSettings");
  const resetSettingsBtn = document.getElementById("resetSettings");
  const exportBtn = document.getElementById("exportBtn");
  const notifyBtn = document.getElementById("notifyBtn");
  const notifyStatusEl = document.getElementById("notifyStatus");

  const DEFAULT_SETTINGS = {
    idleTimeout: 60,
    activeMode: "activity",
    thresholds: "15,30,60,90,120",
    autoExportOnStop: true,
    autoExportDaily: true
  };

  // 초기 설정 값 채우기
  chrome.storage.local.get({ settings: DEFAULT_SETTINGS }, s => {
    settings = s.settings || DEFAULT_SETTINGS;
    if (idleTimeoutEl) idleTimeoutEl.value = settings.idleTimeout;
    if (activeModeEl) activeModeEl.value = settings.activeMode;
    if (thresholdsEl) thresholdsEl.value = Array.isArray(settings.thresholds) ? settings.thresholds.join(",") : settings.thresholds;
    if (autoExportOnStopEl) autoExportOnStopEl.checked = settings.autoExportOnStop;
    if (autoExportDailyEl) autoExportDailyEl.checked = settings.autoExportDaily;
  });

  function getToday() {
    return new Promise((resolve) => {
      chrome.storage.local.get({ today: { date: "", active: 0, open: 0, sessions: 0 } }, r => {
        resolve(r.today || { date: "", active: 0, open: 0, sessions: 0 });
      });
    });
  }

  function getSession() {
    return new Promise((resolve) => {
      chrome.storage.local.get({ session: null }, r => resolve(r.session || null));
    });
  }

  function render() {
    app.innerHTML = "";
    const now = new Date();
    const h = now.getHours(),
      m = now.getMinutes();

    Promise.all([getSession(), getToday()]).then(([session, today]) => {
      const statusEl = document.createElement("div");
      statusEl.className = "status";

      if (session) {
        if (session.paused) {
          statusEl.className = "status pause";
          statusEl.textContent = `일시정지 중 · 오늘 활성 ${Math.round(today.active/60000)}분`;
        } else {
          statusEl.className = "status run";
          const activeHours = (today.active / 3600000).toFixed(2);
          const activeSec = Math.floor(today.active / 1000);
          const openHours = (today.open / 3600000).toFixed(2);
          const openSec = Math.floor(today.open / 1000);
          statusEl.innerHTML = `기록 중 · 오늘 활성 <span class="hours">${activeHours}시간</span> <span class="sec">${activeSec}초</span> · 열어 둔 <span class="hours">${openHours}시간</span> <span class="sec">${openSec}초</span>`;
        }
      } else {
        statusEl.className = "status wait";
        statusEl.textContent = "거래소 탭을 열면 자동으로 기록해요";
      }
      app.appendChild(statusEl);

      // 알림 권한 상태
      if (notifyStatusEl) {
        notifyStatusEl.textContent = notificationPermission;
        notifyStatusEl.className = notificationPermission === "granted" ? "perm-yes" : "perm-no";
      }

      const btns = document.createElement("div");
      btns.className = "btn-row";

      if (session) {
        if (!session.paused) {
          const pauseBtn = document.createElement("button");
          pauseBtn.textContent = "일시정지";
          pauseBtn.className = "secondary";
          pauseBtn.onclick = () => {
            chrome.runtime.sendMessage({ type: "pause" }, () => render());
          };
          btns.appendChild(pauseBtn);
        } else {
          const resumeBtn = document.createElement("button");
          resumeBtn.textContent = "재개";
          resumeBtn.className = "secondary";
          resumeBtn.onclick = () => {
            chrome.runtime.sendMessage({ type: "resume" }, () => render());
          };
          btns.appendChild(resumeBtn);
        }

        const stopBtn = document.createElement("button");
        stopBtn.textContent = "종료";
        stopBtn.className = "danger";
        stopBtn.onclick = () => {
          chrome.runtime.sendMessage({ type: "stop" }, () => render());
        };
        btns.appendChild(stopBtn);

        const exportBtn = document.createElement("button");
        exportBtn.textContent = "오늘 기록 내보내기";
        exportBtn.className = "secondary";
        exportBtn.onclick = () => {
          chrome.runtime.sendMessage({ type: "exportToday" }, (res) => {
            if (res && res.ok && res.data) {
              const blob = new Blob([JSON.stringify(res.data, null, 2)], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `거래소_시간기록_${res.data.date}.json`;
              a.click();
              URL.revokeObjectURL(url);
            }
          });
        };
        btns.appendChild(exportBtn);
      }

      const notifyBtn = document.createElement("button");
      notifyBtn.textContent = notificationPermission === "granted" ? "알림 권한 허용됨" : "알림 허용";
      notifyBtn.className = notificationPermission === "granted" ? "secondary" : "";
      notifyBtn.disabled = notificationPermission === "granted" ? true : false;
      notifyBtn.onclick = () => {
        chrome.runtime.sendMessage({ type: "requestNotificationPermission" }, (res) => {
          if (res && res.ok) notificationPermission = res.permission;
          render();
        });
      };
      btns.appendChild(notifyBtn);

      app.appendChild(btns);

      // 제안 메시지 (활성 시간 기준)
      const activeMin = today.active / 60000;
      const sug = document.createElement("div");
      sug.className = "suggestion";
      if (session && !session.paused) {
        if (activeMin < 5) sug.textContent = "짧게 보고 있어요.";
        else if (activeMin < 30) sug.textContent = "적당히 보고 있어요.";
        else if (activeMin < 60) sug.textContent = "적지 않게 보고 있어요. 잠깐 쉬어 볼까요?";
        else if (activeMin < 90) sug.textContent = "꽤 오래 보고 있어요. 잠깐 멈추고 정리해 볼까요?";
        else sug.textContent = "오래 보고 있어요. 잠깐 멈추고 상황을 정리해 보세요.";
      } else {
        sug.textContent = "기록 중이지 않아요.";
      }
      app.appendChild(sug);
    });
  }

  // 자동 시작 메시지 보내기 (백그라운드 준비 여부와 무관하게 팝업은 먼저 렌더링)
  chrome.runtime.sendMessage({ type: "autoStart" });
  render();

  // 저장소 변경 시 팝업 다시 그리기 (깜빡임 방지: 1초마다 강제 리렌더 대신 변경 시에만)
  chrome.storage.onChanged.addListener((changes, namespace) => {
    if (namespace === "local") render();
  });

  // 설정 저장
  saveSettingsBtn.onclick = () => {
    const idleTimeout = parseInt(idleTimeoutEl.value, 10);
    const activeMode = activeModeEl.value;
    const thresholds = thresholdsEl.value.split(",").map(s => parseInt(s, 10)).filter(n => !isNaN(n));
    const settings = {
      idleTimeout,
      activeMode,
      thresholds,
      autoExportOnStop: autoExportOnStopEl.checked,
      autoExportDaily: autoExportDailyEl.checked
    };
    chrome.storage.local.set({ settings }, () => render());
  };
  resetSettingsBtn.onclick = () => {
    chrome.storage.local.set({ settings: DEFAULT_SETTINGS }, () => {
      idleTimeoutEl.value = DEFAULT_SETTINGS.idleTimeout;
      activeModeEl.value = DEFAULT_SETTINGS.activeMode;
      thresholdsEl.value = DEFAULT_SETTINGS.thresholds;
      if (autoExportOnStopEl) autoExportOnStopEl.checked = DEFAULT_SETTINGS.autoExportOnStop;
      if (autoExportDailyEl) autoExportDailyEl.checked = DEFAULT_SETTINGS.autoExportDaily;
    });
  };

  // 알림 권한 초기 읽기
  if (chrome.notifications && chrome.notifications.permission) {
    notificationPermission = chrome.notifications.permission;
  } else {
    notificationPermission = "default";
  }
  if (notifyStatusEl) {
    notifyStatusEl.textContent = notificationPermission;
    notifyStatusEl.className = notificationPermission === "granted" ? "perm-yes" : "perm-no";
  }
});
