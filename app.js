import { firebaseConfig } from "./firebase-config.js";

import { initializeApp } from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  onAuthStateChanged,
  signOut,
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
  getDatabase,
  ref,
  onValue,
  set,
  query,
  limitToLast,
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-database.js";

// THAY bằng hostname HTTPS cố định của Cloudflare Tunnel, không có dấu / cuối.
// Ví dụ: https://camera.tenmiencuaban.com
const CAMERA_API = "https://desktop-671tav6.taildf92c2.ts.net";

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = getDatabase(firebaseApp);
const $ = (id) => document.getElementById(id);

let creating = false;
let historyCache = [];
let chart = null;
let realtimeStarted = false;
let cameraRefreshTimer = null;

const authView = $("authView");
const appView = $("appView");
const authForm = $("authForm");

function toast(message) {
  const element = $("toast");
  if (!element) return;
  element.textContent = message;
  element.classList.add("show");
  setTimeout(() => element.classList.remove("show"), 2600);
}

function authMessage(message) {
  $("authMessage").textContent = message;
}

$("switchAuth").addEventListener("click", () => {
  creating = !creating;
  $("authTitle").textContent = creating
    ? "Tạo tài khoản mới."
    : "Chào mừng trở lại.";
  $("authHint").textContent = creating
    ? "Đăng ký để quản lý khu vườn của bạn."
    : "Đăng nhập để kết nối với khu vườn của bạn.";
  $("authSubmit").innerHTML = creating
    ? "Tạo tài khoản <span>↗</span>"
    : "Đăng nhập <span>↗</span>";
  $("switchText").textContent = creating
    ? "Đã có tài khoản?"
    : "Chưa có tài khoản?";
  $("switchAuth").textContent = creating ? "Đăng nhập" : "Tạo tài khoản";
  authMessage("");
});

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  authMessage("Đang xử lý...");
  try {
    const email = $("email").value.trim();
    const password = $("password").value;
    if (creating) {
      await createUserWithEmailAndPassword(auth, email, password);
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
    authMessage("");
  } catch (error) {
    authMessage(friendlyAuthError(error.code));
  }
});

function friendlyAuthError(code) {
  return (
    {
      "auth/email-already-in-use": "Email đã được sử dụng.",
      "auth/invalid-email": "Email không hợp lệ.",
      "auth/weak-password": "Mật khẩu cần ít nhất 6 ký tự.",
      "auth/invalid-credential": "Email hoặc mật khẩu không đúng.",
      "auth/network-request-failed": "Không thể kết nối mạng.",
    }[code] || `Có lỗi: ${code || "không xác định"}`
  );
}

$("logoutBtn").addEventListener("click", () => signOut(auth));

onAuthStateChanged(auth, (user) => {
  if (user) {
    authView.classList.add("hidden");
    appView.classList.remove("hidden");
    $("userEmail").textContent = user.email || "Member";
    if (!realtimeStarted) {
      realtimeStarted = true;
      startRealtime();
    }
  } else {
    appView.classList.add("hidden");
    authView.classList.remove("hidden");
    stopCameraAutoRefresh();
  }
});

function startRealtime() {
  const base = "greenhouse";

  onValue(
    ref(db, `${base}/telemetry/latest`),
    (snapshot) => {
      const data = snapshot.val();
      if (!data) return;
      renderTelemetry(data);
      $("connectionText").textContent = "Đang đồng bộ";
      $("lastUpdated").textContent =
        "Cập nhật " +
        new Date(data.ts || Date.now()).toLocaleTimeString("vi-VN");
    },
    (error) => {
      $("connectionText").textContent = "Mất kết nối";
      toast("Không đọc được dữ liệu: " + error.message);
    },
  );

  onValue(ref(db, `${base}/actuatorState`), (snapshot) => {
    renderActuators(snapshot.val() || {});
  });

  onValue(
    query(ref(db, `${base}/telemetry/history`), limitToLast(30)),
    (snapshot) => {
      const values = snapshot.val() || {};
      historyCache = Object.values(values).sort(
        (a, b) => (a.ts || 0) - (b.ts || 0),
      );
      renderHistory();
      renderChart();
    },
  );

  $("todayLabel").textContent = new Date().toLocaleDateString("vi-VN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function renderTelemetry(data) {
  $("temperature").textContent = fmt(data.temperature, 1);
  $("humidity").textContent = fmt(data.humidity, 0);
  $("soil").textContent = fmt(data.soilPercent, 0);
  $("light").textContent = fmt(data.lightRaw, 0);
  $("soilBar").style.width =
    `${Math.max(0, Math.min(100, Number(data.soilPercent) || 0))}%`;
  $("espState").textContent = "ONLINE";
  $("stmState").textContent = data.lightRaw == null ? "--" : "DATA OK";
  $("esp8266State").textContent = "LINKED";
}

function fmt(value, digits) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "--";
}

function renderActuators(data) {
  ["pump", "fan", "light"].forEach((key) => {
    const element = document.querySelector(`[data-command="${key}"]`);
    if (element) element.checked = !!data[key];
    const state = $(key + "State");
    if (state) state.textContent = data[key] ? "ON" : "OFF";
  });
  const angle = Number(data.servo ?? 90);
  $("servoSlider").value = angle;
  $("servoValue").textContent = angle;
}

async function sendCommand(patch) {
  try {
    const user = auth.currentUser;
    if (!user) throw new Error("Chưa đăng nhập");
    await set(ref(db, "greenhouse/commands"), {
      ...patch,
      updatedAt: Date.now(),
      updatedBy: user.uid,
    });
    toast("Đã gửi lệnh đến nhà kính");
  } catch (error) {
    toast("Gửi lệnh thất bại: " + error.message);
  }
}

document.querySelectorAll("[data-command]").forEach((element) => {
  element.addEventListener("change", () => {
    sendCommand({ [element.dataset.command]: element.checked });
  });
});

$("servoSlider").addEventListener("input", (event) => {
  $("servoValue").textContent = event.target.value;
});
$("servoSlider").addEventListener("change", (event) => {
  sendCommand({ servo: Number(event.target.value) });
});

function renderHistory() {
  const rows = historyCache
    .slice()
    .reverse()
    .map(
      (data) => `
    <tr>
      <td>${new Date(data.ts || Date.now()).toLocaleString("vi-VN")}</td>
      <td>${fmt(data.temperature, 1)} °C</td>
      <td>${fmt(data.humidity, 0)} %</td>
      <td>${fmt(data.soilPercent, 0)} %</td>
      <td>${fmt(data.lightRaw, 0)}</td>
    </tr>
  `,
    )
    .join("");
  $("historyRows").innerHTML =
    rows || '<tr><td colspan="5">Chưa có dữ liệu.</td></tr>';
}

function renderChart() {
  const canvas = $("trendChart");
  if (!canvas || typeof Chart === "undefined") return;
  const labels = historyCache.map((data) =>
    new Date(data.ts || Date.now()).toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
    }),
  );
  if (chart) chart.destroy();
  chart = new Chart(canvas, {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          label: "Nhiệt độ °C",
          data: historyCache.map((data) => data.temperature),
          borderColor: "#347d5b",
          backgroundColor: "#347d5b18",
          fill: true,
          tension: 0.35,
          pointRadius: 0,
        },
        {
          label: "Độ ẩm đất %",
          data: historyCache.map((data) => data.soilPercent),
          borderColor: "#c0d66b",
          tension: 0.35,
          pointRadius: 0,
        },
      ],
    },
    options: {
      responsive: true,
      plugins: {
        legend: {
          labels: { usePointStyle: true, boxWidth: 7, font: { size: 10 } },
        },
      },
      scales: {
        x: {
          ticks: { maxTicksLimit: 6, font: { size: 9 } },
          grid: { display: false },
        },
        y: { ticks: { font: { size: 9 } }, grid: { color: "#edf0ea" } },
      },
    },
  });
}
let cameraHistoryRefreshAt = 0;
// CAMERA: ảnh mới nhất

async function refreshLatestCamera() {
  const image = document.getElementById("latestCamera");
  const status = document.getElementById("cameraStatus");
  const updated = document.getElementById("cameraUpdated");
  const liveStatus = document.getElementById("cameraLiveStatus");

  if (!image) return;

  try {
    if (status) status.textContent = "Đang tải ảnh...";
    if (liveStatus) liveStatus.textContent = "CONNECTING";

    const response = await fetch(`${CAMERA_API}/api/status`, {
      cache: "no-store",
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = await response.json();

    if (!data.image_available) {
      throw new Error("Chưa có ảnh camera");
    }

    // Gán trực tiếp ảnh, không preload bằng Image()
    image.onerror = () => {
      if (status) status.textContent = "Không tải được ảnh camera";
      if (liveStatus) liveStatus.textContent = "OFFLINE";
    };

    image.onload = () => {
      if (status) status.textContent = "Đã kết nối - Có ảnh mới nhất";
      if (liveStatus) liveStatus.textContent = "LIVE";
    };

    image.src = `${CAMERA_API}/latest.jpg?t=${Date.now()}`;

    if (updated) {
      updated.textContent = data.last_updated
        ? new Date(data.last_updated).toLocaleString("vi-VN")
        : "Đang cập nhật";
    }
  } catch (error) {
    console.error("Camera error:", error);

    if (status) status.textContent = error.message;
    if (liveStatus) liveStatus.textContent = "OFFLINE";
  }
}

function preloadImage(url) {
  return new Promise((resolve, reject) => {
    const testImage = new Image();

    testImage.onload = () => resolve();

    testImage.onerror = () => {
      reject(new Error("Không tải được ảnh JPEG từ camera server"));
    };

    testImage.src = url;
  });
}

// =====================================================
// CAMERA: LỊCH SỬ ẢNH
// =====================================================

async function loadCameraHistory() {
  const grid = $("cameraGrid");

  if (!grid) return;

  grid.innerHTML = `
    <div class="camera-empty">
      <p>Đang tải lịch sử hình ảnh...</p>
    </div>
  `;

  try {
    const response = await fetch(`${CAMERA_API}/api/images`, {
      method: "GET",
      cache: "no-store",
    });

    if (!response.ok) {
      throw new Error(`Server HTTP ${response.status}`);
    }

    const images = await response.json();

    if (!Array.isArray(images)) {
      throw new Error("Dữ liệu lịch sử ảnh không hợp lệ");
    }

    if (images.length === 0) {
      grid.innerHTML = `
        <div class="camera-empty">
          <p>Chưa có ảnh trong thư mục Camera.</p>
        </div>
      `;
      return;
    }

    grid.replaceChildren();

    images.forEach((item) => {
      const card = document.createElement("article");
      card.className = "camera-card";

      const picture = document.createElement("img");

      picture.loading = "lazy";
      picture.alt = "Greenhouse camera";
      picture.style.width = "100%";
      picture.style.height = "auto";
      picture.style.display = "block";
      picture.style.objectFit = "contain";

      picture.src = new URL(item.url, CAMERA_API).href + `?t=${Date.now()}`;

      // Đường dẫn ảnh được Flask trả về:
      // /images/ten_file.jpg

      const imageUrl = new URL(item.url, CAMERA_API);

      if (
        imageUrl.origin !== new URL(CAMERA_API).origin ||
        !imageUrl.pathname.startsWith("/images/")
      ) {
        return;
      }

      imageUrl.searchParams.set("t", Date.now());

      picture.src = imageUrl.href;

      picture.onerror = () => {
        picture.alt = "Không tải được ảnh";
      };

      const time = document.createElement("div");

      time.textContent = item.time
        ? new Date(item.time).toLocaleString("vi-VN")
        : "Không rõ thời gian";

      const filename = document.createElement("div");

      filename.textContent = item.filename || "Ảnh camera";

      card.append(picture, time, filename);

      grid.append(card);
    });

    if (!grid.children.length) {
      grid.textContent = "Không tìm thấy ảnh hợp lệ.";
    }
  } catch (error) {
    console.error("Camera history error:", error);

    grid.innerHTML = "";

    const message = document.createElement("p");
    message.textContent = "Không tải được lịch sử ảnh: " + error.message;

    const container = document.createElement("div");
    container.className = "camera-empty";
    container.append(message);

    grid.append(container);
  }
}

function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[char],
  );
}

function startCameraAutoRefresh() {
  stopCameraAutoRefresh();

  cameraHistoryRefreshAt = Date.now();

  // Tải ngay khi mở mục Camera
  refreshLatestCamera();
  loadCameraHistory();

  // Kiểm tra ảnh mới nhất mỗi 30 giây
  cameraRefreshTimer = setInterval(() => {
    if (!$("camera")?.classList.contains("active")) {
      return;
    }

    refreshLatestCamera();

    // Tải lại lịch sử mỗi 60 giây
    if (Date.now() - cameraHistoryRefreshAt >= 60000) {
      cameraHistoryRefreshAt = Date.now();
      loadCameraHistory();
    }
  }, 30000);
}

// =====================================================
// DỪNG TỰ ĐỘNG CẬP NHẬT
// =====================================================

function stopCameraAutoRefresh() {
  if (cameraRefreshTimer) {
    clearInterval(cameraRefreshTimer);
  }

  cameraRefreshTimer = null;
}

$("refreshCamera").addEventListener("click", refreshLatestCamera);
$("refreshCameraHistory")?.addEventListener("click", loadCameraHistory);

document.querySelectorAll(".nav-item[data-target]").forEach((button) => {
  button.addEventListener("click", () => {
    document
      .querySelectorAll(".nav-item")
      .forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    document
      .querySelectorAll(".page")
      .forEach((page) => page.classList.remove("active"));
    $(button.dataset.target).classList.add("active");
    $("pageTitle").textContent = {
      overview: "Tổng quan",
      controls: "Điều khiển",
      history: "Lịch sử dữ liệu",
      camera: "Camera",
    }[button.dataset.target];

    if (button.dataset.target === "camera") startCameraAutoRefresh();
    else stopCameraAutoRefresh();
  });
});
