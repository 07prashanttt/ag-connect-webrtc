// app.js — Master Controller: Phone OTP Auth, Routing, Directory & Real-Time Sync
import {
  auth,
  db,
  isConfigured,
  RecaptchaVerifier,
  signInWithPhoneNumber,
  onAuthStateChanged,
  signOut,
  collection,
  doc,
  setDoc,
  getDoc,
  onSnapshot,
  serverTimestamp
} from "./firebase.js";
import { uploadMediaFile } from "./storage.js";
import {
  listenToConversations,
  openChatRoom,
  getActiveChatState,
  cleanupChatListeners,
  clearConversationHistory
} from "./chat.js";
import {
  listenForIncomingCalls,
  listenToCallHistory,
  initiateOutgoingCall,
  presentIncomingCallUI
} from "./webrtc.js";
import { listenToUserGroups, openCreateGroupModal, showGroupInfoModal } from "./groups.js";
import { listenToActiveStatuses, bindStatusUploadModal, openStatusViewer } from "./status.js";
import { syncProfileUI, bindProfileEvents, toggleBlockPeer, setUserPresence } from "./profile.js";

let currentUserProfile = null;
let allRegisteredUsers = [];
let activeChats = [];
let activeGroups = [];
let confirmationResult = null;
let recaptchaVerifier = null;
let unsubscribers = [];

// ==================== INITIALIZATION ====================
document.addEventListener("DOMContentLoaded", () => {
  checkFirebaseConfiguration();
  setupAuthUI();
  setupNavigationUI();
  setupGlobalModals();

  onAuthStateChanged(auth, async (firebaseUser) => {
    if (!firebaseUser) {
      cleanupAllSubscriptions();
      switchScreen("auth-screen");
      return;
    }

    const userRef = doc(db, "users", firebaseUser.uid);
    const snap = await getDoc(userRef);

    if (!snap.exists() || !snap.data().displayName) {
      // Show onboarding step for first-time phone OTP login
      switchScreen("auth-screen");
      document.getElementById("phone-step").classList.add("hidden");
      document.getElementById("otp-step").classList.add("hidden");
      document.getElementById("onboarding-step").classList.remove("hidden");
      bindOnboardingCompletion(firebaseUser);
    } else {
      initializeAuthenticatedApp(firebaseUser.uid);
    }
  });
});

function checkFirebaseConfiguration() {
  if (isConfigured) return;
  const modal = document.getElementById("config-modal");
  modal.classList.remove("hidden");
  document.getElementById("save-config-btn").onclick = () => {
    try {
      const parsed = JSON.parse(document.getElementById("firebase-config-input").value.trim());
      if (!parsed.apiKey || !parsed.projectId) throw new Error("Missing apiKey or projectId");
      localStorage.setItem("ag_connect_firebase_config", JSON.stringify(parsed));
      window.location.reload();
    } catch (err) {
      showToast("Invalid Firebase config JSON");
    }
  };
}

// ==================== PHONE OTP AUTHENTICATION ====================
function setupAuthUI() {
  const countrySelect = document.getElementById("country-select");
  const dialDisplay = document.getElementById("dial-code-display");
  const phoneInput = document.getElementById("phone-input");
  const continueBtn = document.getElementById("continue-phone-btn");
  const arrowBtn = document.getElementById("send-otp-btn");
  const verifyBtn = document.getElementById("verify-otp-btn");
  const changeNumBtn = document.getElementById("change-number-btn");
  const otpDigits = Array.from(document.querySelectorAll(".otp-digit"));

  countrySelect.onchange = () => {
    dialDisplay.textContent = countrySelect.value;
  };

  // Auto-advance 6-digit OTP inputs
  otpDigits.forEach((box, idx) => {
    box.addEventListener("input", () => {
      box.value = box.value.replace(/\D/g, "");
      if (box.value && idx < otpDigits.length - 1) otpDigits[idx + 1].focus();
    });
    box.addEventListener("keydown", (e) => {
      if (e.key === "Backspace" && !box.value && idx > 0) otpDigits[idx - 1].focus();
    });
  });

  const handleSendOTP = async () => {
    const rawNumber = phoneInput.value.replace(/\D/g, "");
    if (rawNumber.length < 7) return showAuthError("Enter a valid mobile number.");

    const fullPhone = `${countrySelect.value}${rawNumber}`;
    setButtonLoading(continueBtn, true);
    hideAuthError();

    try {
      if (!recaptchaVerifier) {
        recaptchaVerifier = new RecaptchaVerifier(auth, "recaptcha-container", { size: "invisible" });
      }
      confirmationResult = await signInWithPhoneNumber(auth, fullPhone, recaptchaVerifier);
      document.getElementById("display-sent-phone").textContent = fullPhone;
      document.getElementById("phone-step").classList.add("hidden");
      document.getElementById("otp-step").classList.remove("hidden");
      otpDigits[0].focus();
      showToast("OTP sent via SMS");
    } catch (err) {
      showAuthError(err.message || "Failed to send SMS OTP. Check Firebase Phone Auth settings.");
      if (recaptchaVerifier) {
        recaptchaVerifier.clear();
        recaptchaVerifier = null;
      }
    } finally {
      setButtonLoading(continueBtn, false);
    }
  };

  continueBtn.onclick = handleSendOTP;
  arrowBtn.onclick = handleSendOTP;

  verifyBtn.onclick = async () => {
    const code = otpDigits.map((d) => d.value).join("");
    if (code.length !== 6 || !confirmationResult) {
      return showAuthError("Enter the 6-digit verification code.");
    }
    setButtonLoading(verifyBtn, true);
    hideAuthError();

    try {
      await confirmationResult.confirm(code);
      showToast("Phone verified!");
    } catch (err) {
      showAuthError("Invalid or expired OTP code. Please try again.");
    } finally {
      setButtonLoading(verifyBtn, false);
    }
  };

  changeNumBtn.onclick = () => {
    otpDigits.forEach((d) => (d.value = ""));
    document.getElementById("otp-step").classList.add("hidden");
    document.getElementById("phone-step").classList.remove("hidden");
    hideAuthError();
  };

  document.getElementById("need-help-btn").onclick = openHelpModal;
}

function bindOnboardingCompletion(firebaseUser) {
  const fileInput = document.getElementById("onboard-avatar-file");
  const preview = document.getElementById("onboard-avatar-preview");
  const placeholder = document.getElementById("onboard-avatar-placeholder");
  let selectedFile = null;

  document.getElementById("onboard-avatar-trigger").onclick = () => fileInput.click();
  fileInput.onchange = (e) => {
    selectedFile = e.target.files[0];
    if (selectedFile) {
      preview.src = URL.createObjectURL(selectedFile);
      preview.classList.remove("hidden");
      placeholder.classList.add("hidden");
    }
  };

  document.getElementById("complete-profile-btn").onclick = async () => {
    const displayName = document.getElementById("onboard-name").value.trim();
    const about = document.getElementById("onboard-about").value.trim() || "Ambition Guru College";
    if (!displayName) return showAuthError("Please enter your full name.");

    let photoURL = "";
    if (selectedFile) {
      const up = await uploadMediaFile(selectedFile, `avatars/${firebaseUser.uid}`);
      photoURL = up.url;
    }

    await setDoc(doc(db, "users", firebaseUser.uid), {
      uid: firebaseUser.uid,
      phoneNumber: firebaseUser.phoneNumber,
      displayName,
      about,
      photoURL,
      online: true,
      lastSeen: serverTimestamp(),
      blockedUsers: [],
      privacy: { showOnline: true, showLastSeen: true, notifications: true }
    });

    initializeAuthenticatedApp(firebaseUser.uid);
  };
}

// ==================== AUTHENTICATED DASHBOARD ====================
function initializeAuthenticatedApp(uid) {
  cleanupAllSubscriptions();
  switchScreen("dashboard-screen");
  setUserPresence(uid, true);

  window.addEventListener("beforeunload", () => setUserPresence(uid, false));

  // 1. Live User Profile Subscription
  const unsubMe = onSnapshot(doc(db, "users", uid), (snap) => {
    if (!snap.exists()) return;
    currentUserProfile = { uid, ...snap.data() };
    syncProfileUI(currentUserProfile);
    bindProfileEvents(currentUserProfile, allRegisteredUsers, showToast);
  });
  unsubscribers.push(unsubMe);

  // 2. Live Registered Users Directory
  const unsubUsers = onSnapshot(collection(db, "users"), (snap) => {
    allRegisteredUsers = snap.docs.map((d) => ({ uid: d.id, ...d.data() }));
  });
  unsubscribers.push(unsubUsers);

  // 3. Live 1-to-1 Conversations
  const unsubChats = listenToConversations({ uid }, (chats) => {
    activeChats = chats;
    renderChatsList();
    bindStatusUploadModal(
      currentUserProfile || { uid },
      chats.flatMap((c) => c.participants),
      showToast
    );
  });
  unsubscribers.push(unsubChats);

  // 4. Live College Groups
  const unsubGroups = listenToUserGroups({ uid }, (groups) => {
    activeGroups = groups;
    renderGroupsList();
  });
  unsubscribers.push(unsubGroups);

  // 5. Live 24h Status Updates
  const unsubStatuses = listenToActiveStatuses({ uid }, (statuses) => {
    renderStatusList(statuses);
  });
  unsubscribers.push(unsubStatuses);

  // 6. Live WebRTC Incoming Calls & History
  const unsubIncomingCalls = listenForIncomingCalls({ uid }, (callData) => {
    if ((currentUserProfile?.blockedUsers || []).includes(callData.callerId)) return;
    presentIncomingCallUI(callData, showToast);
  });
  unsubscribers.push(unsubIncomingCalls);

  const unsubCallHistory = listenToCallHistory({ uid }, (calls) => {
    renderCallHistory(calls);
  });
  unsubscribers.push(unsubCallHistory);
}

// ==================== RENDERERS ====================
function renderChatsList(filterText = "") {
  const listEl = document.getElementById("chat-list");
  const totalUnreadEl = document.getElementById("total-unread-pill");
  listEl.innerHTML = "";

  let totalUnread = 0;
  const term = filterText.toLowerCase();

  const filtered = activeChats.filter((chat) => {
    const peerId = chat.participants.find((id) => id !== currentUserProfile?.uid);
    const peer = chat.participantDetails?.[peerId] || {};
    const name = (peer.displayName || peer.phoneNumber || "").toLowerCase();
    return name.includes(term) || (chat.lastMessage || "").toLowerCase().includes(term);
  });

  if (!filtered.length) {
    listEl.innerHTML = `<div class="empty-state">No conversations yet. Tap the green chat icon below to message classmates!</div>`;
    totalUnreadEl.classList.add("hidden");
    return;
  }

  filtered.forEach((chat) => {
    const peerId = chat.participants.find((id) => id !== currentUserProfile?.uid);
    const livePeer = allRegisteredUsers.find((u) => u.uid === peerId) || chat.participantDetails?.[peerId] || { uid: peerId };
    const unread = chat.unreadCount?.[currentUserProfile?.uid] || 0;
    totalUnread += unread;

    const timeStr = chat.updatedAt?.toDate
      ? chat.updatedAt.toDate().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : "";

    const row = document.createElement("div");
    row.className = "chat-row";
    row.innerHTML = `
      <img src="${
        livePeer.photoURL ||
        `https://ui-avatars.com/api/?name=${encodeURIComponent(livePeer.displayName || "AG")}&background=064e3b&color=22c55e`
      }" alt="" />
      <div class="item-info">
        <div class="item-top-line">
          <h4>${livePeer.displayName || livePeer.phoneNumber || "Student"}</h4>
          <span class="time-label ${unread ? "unread" : ""}">${timeStr}</span>
        </div>
        <div class="item-bottom-line">
          <p>${chat.lastMessage || "Start chatting..."}</p>
          ${unread ? `<span class="badge-pill">${unread}</span>` : ""}
        </div>
      </div>
    `;

    row.onclick = () =>
      openChatRoom({
        chatId: chat.id,
        peerUser: livePeer,
        currentUser: currentUserProfile,
        showToast
      });
    listEl.appendChild(row);
  });

  totalUnreadEl.textContent = totalUnread;
  totalUnreadEl.classList.toggle("hidden", totalUnread === 0);
}

function renderGroupsList() {
  const listEl = document.getElementById("groups-list");
  listEl.innerHTML = "";

  if (!activeGroups.length) {
    listEl.innerHTML = `<div class="empty-state">No groups yet. Create a department or batch group above!</div>`;
    return;
  }

  activeGroups.forEach((grp) => {
    const row = document.createElement("div");
    row.className = "chat-row";
    row.innerHTML = `
      <img src="${
        grp.photoURL || `https://ui-avatars.com/api/?name=${encodeURIComponent(grp.name)}&background=064e3b&color=22c55e`
      }" alt="" />
      <div class="item-info">
        <div class="item-top-line">
          <h4>${grp.name}</h4>
          <span class="time-label">${grp.members?.length || 1} members</span>
        </div>
        <p>${grp.lastMessage || "Tap to open group chat"}</p>
      </div>
    `;
    row.onclick = () => openChatRoom({ groupData: grp, currentUser: currentUserProfile, showToast });
    listEl.appendChild(row);
  });
}

function renderStatusList(statuses) {
  const listEl = document.getElementById("status-list");
  listEl.innerHTML = "";

  if (!statuses.length) {
    listEl.innerHTML = `<div class="empty-state">No active 24-hour status updates.</div>`;
    return;
  }

  statuses.forEach((st) => {
    const row = document.createElement("div");
    row.className = "chat-row";
    const timeStr = st.createdAt?.toDate
      ? st.createdAt.toDate().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : "Recently";

    row.innerHTML = `
      <img src="${
        st.userAvatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(st.userName)}&background=064e3b&color=22c55e`
      }" alt="" />
      <div class="item-info">
        <h4>${st.userId === currentUserProfile?.uid ? "My Status Update" : st.userName}</h4>
        <p>${timeStr} • ${st.caption || (st.mediaType === "video" ? "Video story" : "Photo story")}</p>
      </div>
    `;
    row.onclick = () => openStatusViewer(st, currentUserProfile);
    listEl.appendChild(row);
  });
}

function renderCallHistory(calls) {
  const listEl = document.getElementById("call-history-list");
  listEl.innerHTML = "";

  if (!calls.length) {
    listEl.innerHTML = `<div class="empty-state">No voice or video call history yet.</div>`;
    return;
  }

  calls.forEach((call) => {
    const isOutgoing = call.callerId === currentUserProfile?.uid;
    const peerName = isOutgoing ? call.receiverName : call.callerName;
    const peerAvatar = isOutgoing ? call.receiverAvatar : call.callerAvatar;
    const peerId = isOutgoing ? call.receiverId : call.callerId;
    const timeStr = call.createdAt?.toDate
      ? call.createdAt.toDate().toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
      : "";

    const row = document.createElement("div");
    row.className = "chat-row";
    row.innerHTML = `
      <img src="${
        peerAvatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(peerName || "AG")}&background=064e3b&color=22c55e`
      }" alt="" />
      <div class="item-info">
        <h4>${peerName}</h4>
        <p>${isOutgoing ? "↗ Outgoing" : "↙ Incoming"} ${call.type} • ${call.status} • ${timeStr}</p>
      </div>
      <button class="icon-btn neon-text" title="Call Back">${call.type === "video" ? "📹" : "📞"}</button>
    `;

    row.querySelector("button").onclick = () => {
      const peerObj = allRegisteredUsers.find((u) => u.uid === peerId) || {
        uid: peerId,
        displayName: peerName,
        photoURL: peerAvatar
      };
      initiateOutgoingCall({
        currentUser: currentUserProfile,
        peerUser: peerObj,
        video: call.type === "video",
        showToast
      });
    };
    listEl.appendChild(row);
  });
}

// ==================== NAVIGATION & UI WIRING ====================
function setupNavigationUI() {
  const activateTab = (tabName) => {
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
    document.getElementById(`tab-${tabName}`)?.classList.remove("hidden");

    document.querySelectorAll(".top-tab").forEach((t) => t.classList.toggle("active", t.dataset.tab === tabName));
    document.querySelectorAll(".nav-item").forEach((n) => n.classList.toggle("active", n.dataset.nav === tabName));
  };

  document.querySelectorAll(".top-tab").forEach((btn) => {
    btn.onclick = () => activateTab(btn.dataset.tab);
  });

  document.querySelectorAll(".nav-item").forEach((btn) => {
    btn.onclick = () => activateTab(btn.dataset.nav);
  });

  document.getElementById("header-profile-btn").onclick = () => activateTab("settings");

  // Search Toggle
  document.getElementById("toggle-search-btn").onclick = () => {
    const bar = document.getElementById("search-bar-wrap");
    bar.classList.toggle("open");
    if (bar.classList.contains("open")) document.getElementById("global-search-input").focus();
  };

  document.getElementById("global-search-input").oninput = (e) => {
    renderChatsList(e.target.value);
  };

  // Chat Room Controls
  document.getElementById("back-to-dashboard-btn").onclick = () => {
    cleanupChatListeners();
    document.getElementById("chat-room-screen").classList.add("hidden");
    document.getElementById("dashboard-screen").classList.remove("hidden");
  };

  document.getElementById("start-audio-call-btn").onclick = () => {
    const { activePeer, isGroupChat } = getActiveChatState();
    if (isGroupChat || !activePeer) return showToast("1-to-1 calling only");
    initiateOutgoingCall({ currentUser: currentUserProfile, peerUser: activePeer, video: false, showToast });
  };

  document.getElementById("start-video-call-btn").onclick = () => {
    const { activePeer, isGroupChat } = getActiveChatState();
    if (isGroupChat || !activePeer) return showToast("1-to-1 video calling only");
    initiateOutgoingCall({ currentUser: currentUserProfile, peerUser: activePeer, video: true, showToast });
  };

  // Chat Room Dropdown Menu
  const chatMenu = document.getElementById("chat-dropdown-menu");
  document.getElementById("chat-menu-btn").onclick = () => chatMenu.classList.toggle("hidden");

  document.getElementById("menu-group-info-btn").onclick = () => {
    chatMenu.classList.add("hidden");
    const { activeChatId } = getActiveChatState();
    const grp = activeGroups.find((g) => g.id === activeChatId);
    if (grp) showGroupInfoModal(grp, allRegisteredUsers, currentUserProfile, showToast);
  };

  document.getElementById("menu-block-user-btn").onclick = () => {
    chatMenu.classList.add("hidden");
    const { activePeer } = getActiveChatState();
    if (activePeer) toggleBlockPeer(currentUserProfile, activePeer.uid, showToast);
  };

  document.getElementById("menu-clear-chat-btn").onclick = async () => {
    chatMenu.classList.add("hidden");
    if (confirm("Clear all messages in this conversation?")) {
      await clearConversationHistory();
      showToast("Conversation cleared");
    }
  };

  // Emoji Picker
  const emojiDrawer = document.getElementById("emoji-drawer");
  document.getElementById("emoji-toggle-btn").onclick = () => emojiDrawer.classList.toggle("hidden");
  emojiDrawer.querySelectorAll("span").forEach((sp) => {
    sp.onclick = () => {
      const input = document.getElementById("message-input");
      input.value += sp.textContent;
      input.focus();
    };
  });

  // Logout
  document.getElementById("logout-btn").onclick = async () => {
    if (currentUserProfile) await setUserPresence(currentUserProfile.uid, false);
    await signOut(auth);
  };
}

function setupGlobalModals() {
  document.querySelectorAll(".close-modal-btn").forEach((btn) => {
    btn.onclick = () => btn.closest(".modal-backdrop").classList.add("hidden");
  });

  // Floating Action Button -> New Chat Directory
  document.getElementById("fab-new-chat").onclick = () => {
    const modal = document.getElementById("new-chat-modal");
    const searchInput = document.getElementById("contact-search-input");
    searchInput.value = "";
    renderDirectoryList("");
    modal.classList.remove("hidden");

    searchInput.oninput = (e) => renderDirectoryList(e.target.value);
  };

  // Create Group Modal Trigger
  document.getElementById("open-create-group-btn").onclick = () => {
    openCreateGroupModal(allRegisteredUsers, currentUserProfile, showToast);
  };

  document.getElementById("settings-help-btn").onclick = openHelpModal;
}

function renderDirectoryList(queryStr) {
  const list = document.getElementById("registered-users-list");
  list.innerHTML = "";
  const term = queryStr.toLowerCase();

  const peers = allRegisteredUsers.filter(
    (u) =>
      u.uid !== currentUserProfile?.uid &&
      ((u.displayName || "").toLowerCase().includes(term) || (u.phoneNumber || "").includes(term))
  );

  if (!peers.length) {
    list.innerHTML = `<div class="empty-state">No matching Ambition Guru College users found.</div>`;
    return;
  }

  peers.forEach((user) => {
    const row = document.createElement("div");
    row.className = "chat-row";
    row.innerHTML = `
      <img src="${
        user.photoURL || `https://ui-avatars.com/api/?name=${encodeURIComponent(user.displayName || "AG")}&background=064e3b&color=22c55e`
      }" alt="" />
      <div class="item-info">
        <h4>${user.displayName || user.phoneNumber}</h4>
        <p>${user.about || user.phoneNumber}</p>
      </div>
    `;
    row.onclick = () => {
      document.getElementById("new-chat-modal").classList.add("hidden");
      openChatRoom({ peerUser: user, currentUser: currentUserProfile, showToast });
    };
    list.appendChild(row);
  });
}

function openHelpModal() {
  const modal = document.getElementById("info-modal");
  document.getElementById("info-modal-title").textContent = "AG CONNECT Support";
  document.getElementById("info-modal-body").innerHTML = `
    <p style="font-size:0.88rem;line-height:1.5;color:#d1fae5;">
      <strong>Ambition Guru College Official Communication Portal</strong><br/><br/>
      • <strong>Login:</strong> Select your country code (Nepal +977 default) and enter your registered mobile number to receive a 6-digit SMS OTP.<br/>
      • <strong>Calls:</strong> Grant Microphone & Camera permissions when prompted for WebRTC voice and video calls.<br/>
      • <strong>IT Helpdesk:</strong> Contact the Ambition Guru College Administration Desk if your number is blocked from SMS verification.
    </p>
  `;
  modal.classList.remove("hidden");
}

// ==================== HELPERS ====================
function switchScreen(screenId) {
  document.querySelectorAll(".screen").forEach((s) => s.classList.add("hidden"));
  document.getElementById(screenId)?.classList.remove("hidden");
}

function setButtonLoading(btn, isLoading) {
  btn.disabled = isLoading;
  btn.querySelector(".btn-label")?.classList.toggle("hidden", isLoading);
  btn.querySelector(".spinner")?.classList.toggle("hidden", !isLoading);
}

function showAuthError(msg) {
  const el = document.getElementById("auth-error");
  el.textContent = msg;
  el.classList.remove("hidden");
}

function hideAuthError() {
  document.getElementById("auth-error").classList.add("hidden");
}

export function showToast(message) {
  const container = document.getElementById("toast-container");
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => toast.remove(), 3200);
}

function cleanupAllSubscriptions() {
  unsubscribers.forEach((unsub) => typeof unsub === "function" && unsub());
  unsubscribers = [];
  cleanupChatListeners();
}
