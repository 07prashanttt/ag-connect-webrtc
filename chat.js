// chat.js — Real-Time 1-to-1 Messaging, Typing Indicators, Read Receipts & Replies
import {
  db,
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  onSnapshot,
  serverTimestamp,
  increment
} from "./firebase.js";
import { uploadMediaFile } from "./storage.js";

let activeChatId = null;
let activePeer = null;
let isGroupChat = false;
let messagesUnsub = null;
let chatMetaUnsub = null;
let peerPresenceUnsub = null;
let replyContext = null;
let typingTimeout = null;

export function getDeterministicChatId(uid1, uid2) {
  return [uid1, uid2].sort().join("_");
}

/**
 * Subscribe to the user's real-time conversation list
 */
export function listenToConversations(currentUser, onUpdate) {
  const q = query(
    collection(db, "chats"),
    where("participants", "array-contains", currentUser.uid)
  );

  return onSnapshot(q, (snapshot) => {
    const chats = snapshot.docs.map((d) => ({ id: d.id, ...d.data() }));
    chats.sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));
    onUpdate(chats);
  });
}

/**
 * Open a 1-to-1 or Group Chat Room
 */
export async function openChatRoom({ chatId, peerUser = null, groupData = null, currentUser, showToast }) {
  cleanupChatListeners();

  isGroupChat = Boolean(groupData);
  activePeer = peerUser;
  activeChatId = isGroupChat ? groupData.id : chatId || getDeterministicChatId(currentUser.uid, peerUser.uid);

  const screen = document.getElementById("chat-room-screen");
  const dash = document.getElementById("dashboard-screen");
  dash.classList.add("hidden");
  screen.classList.remove("hidden");

  // Update Header UI
  const peerNameEl = document.getElementById("chat-peer-name");
  const peerAvatarEl = document.getElementById("chat-peer-avatar");
  const peerStatusEl = document.getElementById("chat-peer-status");
  const groupInfoBtn = document.getElementById("menu-group-info-btn");

  if (isGroupChat) {
    peerNameEl.textContent = groupData.name;
    peerAvatarEl.src =
      groupData.photoURL || `https://ui-avatars.com/api/?name=${encodeURIComponent(groupData.name)}&background=064e3b&color=22c55e`;
    peerStatusEl.textContent = `${groupData.members?.length || 1} members`;
    groupInfoBtn.classList.remove("hidden");
  } else {
    peerNameEl.textContent = peerUser.displayName || peerUser.phoneNumber;
    peerAvatarEl.src =
      peerUser.photoURL || `https://ui-avatars.com/api/?name=${encodeURIComponent(peerUser.displayName || "AG")}&background=064e3b&color=22c55e`;
    groupInfoBtn.classList.add("hidden");

    // Ensure 1-to-1 chat document exists
    const chatRef = doc(db, "chats", activeChatId);
    const snap = await getDoc(chatRef);
    if (!snap.exists()) {
      await setDoc(chatRef, {
        participants: [currentUser.uid, peerUser.uid],
        participantDetails: {
          [currentUser.uid]: {
            displayName: currentUser.displayName,
            photoURL: currentUser.photoURL || "",
            phoneNumber: currentUser.phoneNumber
          },
          [peerUser.uid]: {
            displayName: peerUser.displayName,
            photoURL: peerUser.photoURL || "",
            phoneNumber: peerUser.phoneNumber
          }
        },
        lastMessage: "",
        updatedAt: serverTimestamp(),
        unreadCount: { [currentUser.uid]: 0, [peerUser.uid]: 0 },
        typing: {}
      });
    } else {
      await updateDoc(chatRef, { [`unreadCount.${currentUser.uid}`]: 0 });
    }

    // Listen to Peer Online / Last-Seen Status
    peerPresenceUnsub = onSnapshot(doc(db, "users", peerUser.uid), (uSnap) => {
      if (!uSnap.exists()) return;
      const u = uSnap.data();
      if (u.privacy?.showOnline !== false && u.online) {
        peerStatusEl.textContent = "Online";
      } else if (u.privacy?.showLastSeen !== false && u.lastSeen) {
        const dt = u.lastSeen.toDate();
        peerStatusEl.textContent = `Last seen ${dt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
      } else {
        peerStatusEl.textContent = "Ambition Guru College";
      }
    });
  }

  // Listen to Typing Indicator on Chat / Group Doc
  const parentCollection = isGroupChat ? "groups" : "chats";
  chatMetaUnsub = onSnapshot(doc(db, parentCollection, activeChatId), (snap) => {
    if (!snap.exists()) return;
    const data = snap.data();
    const typingMap = data.typing || {};
    const someoneTyping = Object.entries(typingMap).some(([uid, isTyping]) => uid !== currentUser.uid && isTyping);
    if (someoneTyping) {
      peerStatusEl.textContent = "typing...";
    } else if (isGroupChat) {
      peerStatusEl.textContent = `${data.members?.length || 1} members`;
    }
  });

  // Listen to Real-Time Messages Subcollection
  const msgsRef = collection(db, parentCollection, activeChatId, "messages");
  const msgsQuery = query(msgsRef, orderBy("createdAt", "asc"));

  messagesUnsub = onSnapshot(msgsQuery, async (snapshot) => {
    const container = document.getElementById("messages-container");
    container.innerHTML = "";

    for (const docSnap of snapshot.docs) {
      const msg = { id: docSnap.id, ...docSnap.data() };
      renderMessageBubble(container, msg, currentUser, parentCollection);

      // Mark incoming messages as 'seen'
      if (msg.senderId !== currentUser.uid && msg.status !== "seen") {
        updateDoc(doc(db, parentCollection, activeChatId, "messages", msg.id), {
          status: "seen"
        }).catch(() => {});
      }
    }

    if (!isGroupChat) {
      updateDoc(doc(db, "chats", activeChatId), {
        [`unreadCount.${currentUser.uid}`]: 0
      }).catch(() => {});
    }

    container.scrollTop = container.scrollHeight;
  });

  bindComposerEvents(currentUser, parentCollection, showToast);
}

function renderMessageBubble(container, msg, currentUser, parentCollection) {
  const isMe = msg.senderId === currentUser.uid;
  const bubble = document.createElement("div");
  bubble.className = `msg-bubble ${isMe ? "msg-outgoing" : "msg-incoming"}`;

  let html = "";
  if (isGroupChat && !isMe) {
    html += `<div class="msg-sender-tag">${escapeHtml(msg.senderName || "Member")}</div>`;
  }

  if (msg.replyTo) {
    html += `<div class="msg-quote"><strong>${escapeHtml(msg.replyTo.senderName)}</strong><br/>${escapeHtml(msg.replyTo.text)}</div>`;
  }

  if (msg.deleted) {
    html += `<em style="opacity:0.65;">🚫 This message was deleted</em>`;
  } else {
    if (msg.mediaUrl) {
      if (msg.mediaType === "image") {
        html += `<img src="${msg.mediaUrl}" class="msg-media" alt="Photo" loading="lazy" />`;
      } else if (msg.mediaType === "video") {
        html += `<video src="${msg.mediaUrl}" class="msg-media" controls playsinline></video>`;
      } else {
        html += `<a href="${msg.mediaUrl}" target="_blank" rel="noopener" style="color:#a7f3d0;display:block;margin-bottom:4px;">📄 ${escapeHtml(msg.fileName || "Attachment")}</a>`;
      }
    }
    if (msg.text) {
      html += `<div>${escapeHtml(msg.text)}</div>`;
    }
  }

  const timeStr = msg.createdAt?.toDate
    ? msg.createdAt.toDate().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : "...";

  let ticks = "";
  if (isMe && !msg.deleted) {
    if (msg.status === "seen") ticks = `<span class="tick-seen">✓✓</span>`;
    else if (msg.status === "delivered") ticks = `<span>✓✓</span>`;
    else ticks = `<span>✓</span>`;
  }

  html += `<div class="msg-meta"><span>${timeStr}</span>${ticks}</div>`;
  bubble.innerHTML = html;

  // Tap/Click Message for Reply or Delete
  bubble.addEventListener("click", () => {
    if (msg.deleted) return;
    setReplyContext({
      id: msg.id,
      senderName: isMe ? "You" : msg.senderName || activePeer?.displayName || "Contact",
      text: msg.text || `[${msg.mediaType || "Media"}]`
    });
  });

  if (isMe && !msg.deleted) {
    bubble.addEventListener("contextmenu", async (e) => {
      e.preventDefault();
      if (confirm("Delete this message for everyone?")) {
        await updateDoc(doc(db, parentCollection, activeChatId, "messages", msg.id), {
          deleted: true,
          text: "",
          mediaUrl: ""
        });
      }
    });
  }

  container.appendChild(bubble);
}

function setReplyContext(ctx) {
  replyContext = ctx;
  const bar = document.getElementById("reply-preview-bar");
  document.getElementById("reply-sender-name").textContent = `Replying to ${ctx.senderName}`;
  document.getElementById("reply-text-snippet").textContent = ctx.text;
  bar.classList.remove("hidden");
  document.getElementById("message-input").focus();
}

export function clearReplyContext() {
  replyContext = null;
  document.getElementById("reply-preview-bar").classList.add("hidden");
}

function bindComposerEvents(currentUser, parentCollection, showToast) {
  const input = document.getElementById("message-input");
  const sendBtn = document.getElementById("send-message-btn");
  const mediaInput = document.getElementById("attach-media-input");
  const fileInput = document.getElementById("attach-file-input");

  const sendText = async () => {
    const text = input.value.trim();
    if (!text || !activeChatId) return;
    input.value = "";
    await dispatchMessage({ text, currentUser, parentCollection });
  };

  sendBtn.onclick = sendText;
  input.onkeydown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      sendText();
    }
  };

  // Real-time typing status update
  input.oninput = () => {
    if (!activeChatId) return;
    updateDoc(doc(db, parentCollection, activeChatId), {
      [`typing.${currentUser.uid}`]: true
    }).catch(() => {});

    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
      updateDoc(doc(db, parentCollection, activeChatId), {
        [`typing.${currentUser.uid}`]: false
      }).catch(() => {});
    }, 1800);
  };

  const handleFileUpload = async (file) => {
    if (!file) return;
    const progressWrap = document.getElementById("upload-progress-bar");
    const progressFill = document.getElementById("upload-progress-fill");
    progressWrap.classList.remove("hidden");

    try {
      const uploaded = await uploadMediaFile(file, `chats/${activeChatId}`, (pct) => {
        progressFill.style.width = `${pct}%`;
      });
      await dispatchMessage({
        text: "",
        mediaUrl: uploaded.url,
        mediaType: uploaded.type,
        fileName: uploaded.name,
        currentUser,
        parentCollection
      });
    } catch (err) {
      showToast(err.message || "Upload failed");
    } finally {
      progressWrap.classList.add("hidden");
      progressFill.style.width = "0%";
    }
  };

  mediaInput.onchange = (e) => {
    handleFileUpload(e.target.files[0]);
    e.target.value = "";
  };
  fileInput.onchange = (e) => {
    handleFileUpload(e.target.files[0]);
    e.target.value = "";
  };
}

async function dispatchMessage({ text = "", mediaUrl = "", mediaType = "", fileName = "", currentUser, parentCollection }) {
  const payload = {
    senderId: currentUser.uid,
    senderName: currentUser.displayName || currentUser.phoneNumber,
    text,
    mediaUrl,
    mediaType,
    fileName,
    replyTo: replyContext ? { ...replyContext } : null,
    status: "delivered",
    deleted: false,
    createdAt: serverTimestamp()
  };

  clearReplyContext();

  await addDoc(collection(db, parentCollection, activeChatId, "messages"), payload);

  const previewText = text || (mediaType === "image" ? "📷 Photo" : mediaType === "video" ? "🎥 Video" : `📄 ${fileName}`);
  const parentUpdate = {
    lastMessage: previewText,
    updatedAt: serverTimestamp(),
    [`typing.${currentUser.uid}`]: false
  };

  if (!isGroupChat && activePeer) {
    parentUpdate[`unreadCount.${activePeer.uid}`] = increment(1);
  }

  await updateDoc(doc(db, parentCollection, activeChatId), parentUpdate);
}

export async function clearConversationHistory() {
  if (!activeChatId) return;
  const parentCollection = isGroupChat ? "groups" : "chats";
  const snap = await getDocs(collection(db, parentCollection, activeChatId, "messages"));
  await Promise.all(snap.docs.map((d) => deleteDoc(d.ref)));
  await updateDoc(doc(db, parentCollection, activeChatId), { lastMessage: "" });
}

export function getActiveChatState() {
  return { activeChatId, activePeer, isGroupChat };
}

export function cleanupChatListeners() {
  if (messagesUnsub) messagesUnsub();
  if (chatMetaUnsub) chatMetaUnsub();
  if (peerPresenceUnsub) peerPresenceUnsub();
  messagesUnsub = null;
  chatMetaUnsub = null;
  peerPresenceUnsub = null;
  clearReplyContext();
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
