// status.js — 24-Hour Expiring Photo/Video Status Updates, Seen-By & Privacy
import {
  db,
  collection,
  doc,
  addDoc,
  updateDoc,
  query,
  where,
  orderBy,
  onSnapshot,
  serverTimestamp,
  Timestamp,
  arrayUnion
} from "./firebase.js";
import { uploadMediaFile } from "./storage.js";

let viewerTimer = null;

/**
 * Listen to active statuses that have not yet expired (expiresAt > now)
 */
export function listenToActiveStatuses(currentUser, onUpdate) {
  const now = Timestamp.now();
  const q = query(
    collection(db, "statuses"),
    where("expiresAt", ">", now),
    orderBy("expiresAt", "desc")
  );

  return onSnapshot(q, (snap) => {
    const items = snap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((st) => st.privacy === "all" || st.userId === currentUser.uid || st.allowedUsers?.includes(currentUser.uid));
    onUpdate(items);
  });
}

export function bindStatusUploadModal(currentUser, contactIds, showToast) {
  const modal = document.getElementById("status-upload-modal");
  const openBtn = document.getElementById("add-status-btn");
  const publishBtn = document.getElementById("publish-status-btn");
  const fileInput = document.getElementById("status-file-input");
  const captionInput = document.getElementById("status-caption-input");
  const privacySelect = document.getElementById("status-privacy-select");

  openBtn.onclick = () => {
    fileInput.value = "";
    captionInput.value = "";
    modal.classList.remove("hidden");
  };

  publishBtn.onclick = async () => {
    const file = fileInput.files[0];
    if (!file) return showToast("Select a photo or video first");

    publishBtn.disabled = true;
    publishBtn.textContent = "UPLOADING...";

    try {
      const uploaded = await uploadMediaFile(file, `statuses/${currentUser.uid}`);
      const expiresAt = Timestamp.fromDate(new Date(Date.now() + 24 * 60 * 60 * 1000));

      await addDoc(collection(db, "statuses"), {
        userId: currentUser.uid,
        userName: currentUser.displayName || currentUser.phoneNumber,
        userAvatar: currentUser.photoURL || "",
        mediaUrl: uploaded.url,
        mediaType: uploaded.type,
        caption: captionInput.value.trim(),
        privacy: privacySelect.value,
        allowedUsers: privacySelect.value === "contacts" ? contactIds : [],
        seenBy: [],
        createdAt: serverTimestamp(),
        expiresAt
      });

      modal.classList.add("hidden");
      showToast("Status published for 24 hours!");
    } catch (err) {
      showToast(err.message || "Status upload failed");
    } finally {
      publishBtn.disabled = false;
      publishBtn.textContent = "PUBLISH STATUS";
    }
  };
}

export async function openStatusViewer(statusItem, currentUser) {
  const modal = document.getElementById("status-viewer-modal");
  const stage = document.getElementById("status-media-stage");
  const bar = document.getElementById("status-timer-bar");

  document.getElementById("viewer-user-name").textContent = statusItem.userName;
  document.getElementById("viewer-user-avatar").src =
    statusItem.userAvatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(statusItem.userName)}&background=064e3b&color=22c55e`;
  document.getElementById("viewer-caption").textContent = statusItem.caption || "";

  const created = statusItem.createdAt?.toDate ? statusItem.createdAt.toDate() : new Date();
  document.getElementById("viewer-time").textContent = created.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit"
  });

  // Record view in seenBy array
  if (statusItem.userId !== currentUser.uid) {
    updateDoc(doc(db, "statuses", statusItem.id), {
      seenBy: arrayUnion({
        uid: currentUser.uid,
        name: currentUser.displayName || currentUser.phoneNumber
      })
    }).catch(() => {});
  }

  const viewsCount = statusItem.seenBy?.length || 0;
  const viewerNames = (statusItem.seenBy || []).map((v) => v.name).join(", ");
  document.getElementById("viewer-seen-by").textContent =
    statusItem.userId === currentUser.uid && viewsCount > 0
      ? `👁 ${viewsCount} views (${viewerNames})`
      : `👁 ${viewsCount} views`;

  stage.innerHTML =
    statusItem.mediaType === "video"
      ? `<video src="${statusItem.mediaUrl}" autoplay playsinline controls></video>`
      : `<img src="${statusItem.mediaUrl}" alt="Status" />`;

  modal.classList.remove("hidden");

  // 7-second progress bar auto-close
  clearInterval(viewerTimer);
  let pct = 0;
  bar.style.width = "0%";
  viewerTimer = setInterval(() => {
    pct += 2;
    bar.style.width = `${pct}%`;
    if (pct >= 100) {
      closeStatusViewer();
    }
  }, 140);

  document.getElementById("close-status-viewer").onclick = closeStatusViewer;
}

export function closeStatusViewer() {
  clearInterval(viewerTimer);
  document.getElementById("status-viewer-modal").classList.add("hidden");
  document.getElementById("status-media-stage").innerHTML = "";
}
