// profile.js — User Profile, Avatar Upload, Online/Last-Seen Privacy & Blocked Contacts
import {
  db,
  doc,
  updateDoc,
  serverTimestamp,
  arrayUnion,
  arrayRemove
} from "./firebase.js";
import { uploadMediaFile } from "./storage.js";

export function syncProfileUI(userProfile) {
  const defaultAvatar = `https://ui-avatars.com/api/?name=${encodeURIComponent(
    userProfile.displayName || "AG"
  )}&background=064e3b&color=22c55e`;
  const avatarUrl = userProfile.photoURL || defaultAvatar;

  document.getElementById("header-user-avatar").src = avatarUrl;
  document.getElementById("status-my-avatar").src = avatarUrl;
  document.getElementById("settings-avatar").src = avatarUrl;

  document.getElementById("settings-display-name").textContent = userProfile.displayName || "Student";
  document.getElementById("settings-phone").textContent = userProfile.phoneNumber || "";
  document.getElementById("settings-about").textContent = userProfile.about || "Ambition Guru College";

  document.getElementById("toggle-online-privacy").checked = userProfile.privacy?.showOnline !== false;
  document.getElementById("toggle-lastseen-privacy").checked = userProfile.privacy?.showLastSeen !== false;
  document.getElementById("toggle-notifications").checked = userProfile.privacy?.notifications !== false;
  document.getElementById("blocked-count-badge").textContent = (userProfile.blockedUsers || []).length;
}

export function bindProfileEvents(currentUser, allUsers, showToast) {
  // Change Avatar Photo
  const avatarTrigger = document.getElementById("edit-avatar-trigger");
  const avatarInput = document.getElementById("settings-avatar-input");
  avatarTrigger.onclick = () => avatarInput.click();

  avatarInput.onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      showToast("Updating profile picture...");
      const up = await uploadMediaFile(file, `avatars/${currentUser.uid}`);
      await updateDoc(doc(db, "users", currentUser.uid), { photoURL: up.url });
      showToast("Profile photo updated!");
    } catch (err) {
      showToast(err.message || "Avatar update failed");
    }
  };

  // Edit Display Name & About Modal
  const editModal = document.getElementById("edit-profile-modal");
  document.getElementById("edit-profile-modal-btn").onclick = () => {
    document.getElementById("edit-name-input").value = currentUser.displayName || "";
    document.getElementById("edit-about-input").value = currentUser.about || "";
    editModal.classList.remove("hidden");
  };

  document.getElementById("save-profile-changes-btn").onclick = async () => {
    const displayName = document.getElementById("edit-name-input").value.trim();
    const about = document.getElementById("edit-about-input").value.trim();
    if (!displayName) return showToast("Display name cannot be empty");

    await updateDoc(doc(db, "users", currentUser.uid), { displayName, about });
    editModal.classList.add("hidden");
    showToast("Profile saved");
  };

  // Privacy Toggles
  document.getElementById("toggle-online-privacy").onchange = async (e) => {
    await updateDoc(doc(db, "users", currentUser.uid), {
      "privacy.showOnline": e.target.checked,
      online: e.target.checked
    });
    showToast("Online visibility updated");
  };

  document.getElementById("toggle-lastseen-privacy").onchange = async (e) => {
    await updateDoc(doc(db, "users", currentUser.uid), {
      "privacy.showLastSeen": e.target.checked
    });
    showToast("Last-seen privacy updated");
  };

  document.getElementById("toggle-notifications").onchange = async (e) => {
    await updateDoc(doc(db, "users", currentUser.uid), {
      "privacy.notifications": e.target.checked
    });
    showToast("Notification preference saved");
  };

  // Blocked Contacts Modal
  document.getElementById("view-blocked-btn").onclick = () => {
    const modal = document.getElementById("info-modal");
    const body = document.getElementById("info-modal-body");
    document.getElementById("info-modal-title").textContent = "Blocked Contacts";

    const blocked = currentUser.blockedUsers || [];
    if (!blocked.length) {
      body.innerHTML = `<p class="empty-state">No blocked contacts.</p>`;
    } else {
      body.innerHTML = "";
      blocked.forEach((uid) => {
        const u = allUsers.find((item) => item.uid === uid) || { uid, displayName: uid };
        const row = document.createElement("div");
        row.className = "setting-row";
        row.innerHTML = `
          <span>${u.displayName || u.phoneNumber}</span>
          <button class="btn-chip">Unblock</button>
        `;
        row.querySelector("button").onclick = async () => {
          await updateDoc(doc(db, "users", currentUser.uid), { blockedUsers: arrayRemove(uid) });
          showToast("Contact unblocked");
          modal.classList.add("hidden");
        };
        body.appendChild(row);
      });
    }
    modal.classList.remove("hidden");
  };
}

export async function toggleBlockPeer(currentUser, peerUid, showToast) {
  const isBlocked = (currentUser.blockedUsers || []).includes(peerUid);
  await updateDoc(doc(db, "users", currentUser.uid), {
    blockedUsers: isBlocked ? arrayRemove(peerUid) : arrayUnion(peerUid)
  });
  showToast(isBlocked ? "Contact unblocked" : "Contact blocked");
}

export async function setUserPresence(uid, isOnline) {
  if (!uid) return;
  await updateDoc(doc(db, "users", uid), {
    online: isOnline,
    lastSeen: serverTimestamp()
  }).catch(() => {});
}
