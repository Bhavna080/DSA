const STORAGE_KEY = "securescan_history_v1";

const samples = {
  safe: "Hello! The project meeting has been moved to 10 AM tomorrow. Please bring your notes.",
  suspicious: "Your account has been blocked. Click this link to confirm your account immediately.",
  high: "Congratulations! You won a lottery. Claim your free prize now and send your bank details. Verify your password immediately."
};

let history = loadHistory();
const $ = (id) => document.getElementById(id);

function loadHistory() {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function saveHistory() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(history));
  } catch {
    showToast("Could not save scan history in this browser.");
  }
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[char]));
}

function formatDate(value) {
  return new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

function showToast(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove("show"), 3200);
}

async function scan(message) {
  const clean = message.trim();
  if (!clean) {
    showToast("Enter a message before scanning.");
    return;
  }

  const scanButton = $("scanButton");
  const originalButtonText = scanButton.innerHTML;
  scanButton.disabled = true;
  scanButton.textContent = "Analyzing...";

  try {
    const response = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: clean })
    });

    let result;
    try {
      result = await response.json();
    } catch {
      throw new Error("The server returned an unreadable response.");
    }

    if (!response.ok) {
      throw new Error(result.error || "The analysis request failed.");
    }

    if (
      typeof result.score !== "number" ||
      typeof result.label !== "string" ||
      !Array.isArray(result.matches)
    ) {
      throw new Error("The server response did not contain a valid analysis report.");
    }

    const record = {
      id: Date.now(),
      message: clean,
      score: result.score,
      label: result.label,
      kind: result.kind,
      matches: result.matches.map(match => match.label),
      createdAt: new Date().toISOString()
    };

    history.unshift(record);
    history = history.slice(0, 100);
    saveHistory();

    renderResult(result);
    renderDashboard();
    renderHistory();
    showToast("C backend analysis completed.");
  } catch (error) {
    console.error("SecureScan request failed:", error);
    showToast(error.message || "Could not reach the C analysis backend. Start the server and try again.");
  } finally {
    scanButton.disabled = false;
    scanButton.innerHTML = originalButtonText;
  }
}

function renderResult(result) {
  $("emptyResults").classList.add("hidden");
  $("resultContent").classList.remove("hidden");

  const status = $("resultStatus");
  status.className = `result-status ${result.kind}`;
  $("resultLabel").textContent = result.label;
  $("scoreBadge").textContent = `${result.score} / 10`;
  $("scoreText").textContent = `${result.score} / 10`;
  $("scoreBar").style.width = `${result.score * 10}%`;
  $("patternCount").textContent = `${result.matches.length} FOUND`;

  $("patternList").innerHTML = result.matches.length
    ? result.matches.map(match => `
        <div class="pattern-item">
          <span>${escapeHTML(match.label)}</span>
          <span>+${match.points} pts</span>
        </div>
      `).join("")
    : `<div class="no-pattern">No configured suspicious patterns matched this message.</div>`;

  $("recommendationText").textContent = result.note;
  $("resultsPanel").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function renderDashboard() {
  const safe = history.filter(item => item.score === 0).length;
  const flagged = history.length - safe;
  const high = history.filter(item => item.kind === "high").length;

  $("totalScans").textContent = history.length;
  $("safeScans").textContent = safe;
  $("flaggedScans").textContent = flagged;
  $("highScans").textContent = high;

  const recent = history.slice(0, 4);
  $("recentList").innerHTML = recent.length
    ? recent.map(item => `
        <div class="recent-item">
          <div class="recent-message">
            <strong>${escapeHTML(item.message)}</strong>
            <small>${formatDate(item.createdAt)}</small>
          </div>
          <span class="badge ${item.kind}">${escapeHTML(item.label)}</span>
        </div>
      `).join("")
    : `<div class="empty-state"><span>◷</span><strong>No scans yet</strong><small>Your recent message scans will appear here.</small></div>`;
}

function renderHistory() {
  const query = ($("historySearch")?.value || "").toLowerCase();
  const filtered = history.filter(item => item.message.toLowerCase().includes(query));

  $("historyCount").textContent = `${filtered.length} record${filtered.length === 1 ? "" : "s"}`;
  $("historyTable").innerHTML = filtered.length
    ? filtered.map(item => `
        <tr>
          <td class="preview-cell" title="${escapeHTML(item.message)}">${escapeHTML(item.message)}</td>
          <td><span class="badge ${item.kind}">${escapeHTML(item.label)}</span></td>
          <td>${item.score} / 10</td>
          <td>${formatDate(item.createdAt)}</td>
        </tr>
      `).join("")
    : `<tr><td colspan="4" class="table-empty">${query ? "No matching scans found." : "No scan records available yet."}</td></tr>`;
}

function updateCount(input, target, suffix = "") {
  target.textContent = `${input.value.length} / 3000${suffix}`;
}

function navigate(view) {
  document.querySelectorAll(".view").forEach(section => section.classList.remove("active-view"));
  document.querySelectorAll(".nav-item").forEach(button => {
    button.classList.toggle("active", button.dataset.view === view);
  });

  $(`${view}View`).classList.add("active-view");
  $("pageName").textContent = ({
    dashboard: "Dashboard",
    scanner: "Message scanner",
    history: "Scan history",
    about: "About project"
  })[view];

  $("sidebar").classList.remove("open");
  if (view === "history") renderHistory();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

document.querySelectorAll("[data-view]").forEach(button =>
  button.addEventListener("click", () => navigate(button.dataset.view))
);
document.querySelectorAll("[data-go]").forEach(button =>
  button.addEventListener("click", () => navigate(button.dataset.go))
);

$("menuButton").addEventListener("click", () => $("sidebar").classList.toggle("open"));

$("quickMessage").addEventListener("input", () =>
  updateCount($("quickMessage"), $("quickCount"))
);
$("messageInput").addEventListener("input", () =>
  updateCount($("messageInput"), $("mainCount"), " characters")
);

$("quickScan").addEventListener("click", () => {
  const message = $("quickMessage").value;
  navigate("scanner");
  $("messageInput").value = message;
  updateCount($("messageInput"), $("mainCount"), " characters");
  scan(message);
});

$("scanButton").addEventListener("click", () => scan($("messageInput").value));

$("clearMessage").addEventListener("click", () => {
  $("messageInput").value = "";
  updateCount($("messageInput"), $("mainCount"), " characters");
  $("messageInput").focus();
});

$("scanAnother").addEventListener("click", () => {
  $("messageInput").value = "";
  updateCount($("messageInput"), $("mainCount"), " characters");
  $("emptyResults").classList.remove("hidden");
  $("resultContent").classList.add("hidden");
  $("messageInput").focus();
});

document.querySelectorAll("[data-sample]").forEach(button =>
  button.addEventListener("click", () => {
    $("messageInput").value = samples[button.dataset.sample];
    updateCount($("messageInput"), $("mainCount"), " characters");
  })
);

$("historySearch").addEventListener("input", renderHistory);

$("clearHistory").addEventListener("click", () => {
  if (!history.length) {
    showToast("There is no history to clear.");
    return;
  }

  if (confirm("Clear all scan history stored in this browser?")) {
    history = [];
    saveHistory();
    renderDashboard();
    renderHistory();
    showToast("Scan history cleared.");
  }
});

renderDashboard();
renderHistory();
