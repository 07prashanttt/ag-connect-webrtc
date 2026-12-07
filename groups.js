// groups.js — College Group Creation, Member Management & Group Messaging
import {
  db,
  collection,
  doc,
  addDoc,
  updateDoc,
  query,
  where,
  onSnapshot,
  serverTimestamp,
  arrayUnion,
  arrayRemove
} from "./firebase.js";
import { uploadMediaFile } from "./storage.js";
import { openChatRoom } from "./chat.js";

export function listenToUserGroups(currentUser, onUpdate) {
  const q = query(
    collection(db, "groups"),
    where("members", "array-contains", currentUser.uid)
  );

  return onSnapshot(q, (snap) => {
    const groups = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    groups.sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));
    onUpdate(groups);
  });
}

export function openCreateGroupModal(allUsers, currentUser, showToast) {
  const modal = document.getElementById("group-modal");
  const checklist = document.getElementById("group-members-checklist");
  const nameInput = document.getElementById("group-name-input");
  const photoInput = document.getElementById("group-photo-input");
  const saveBtn = document.getElementById("save-group-btn");

  nameInput.value = "";
  photoInput.value = "";
  checklist.innerHTML = "";

  allUsers
    .filter((u) => u.uid !== currentUser.uid)
    .forEach((user) => {
      const row = document.createElement("label");
      row.className = "setting-row";
      row.innerHTML = `
        <span>${user.displayName || user.phoneNumber} <small style="color:#9ca3af;">(${user.phoneNumber})</small></span>
        <input type="checkbox" value="${user.uid}" class="neon-switch group-member-cb" />
      `;
      checklist.appendChild(row);
    });

  modal.classList.remove("hidden");

  saveBtn.onclick = async () => {
    const groupName = nameInput.value.trim();
    if (!groupName) return showToast("Enter a group name");

    const selectedUids = Array.from(checklist.querySelectorAll(".group-member-cb:checked")).map(
      (cb) => cb.value
    );
    const members = Array.from(new Set([currentUser.uid, ...selectedUids]));

    saveBtn.disabled = true;
    saveBtn.textContent = "CREATING...";

    try {
      let photoURL = "";
      if (photoInput.files[0]) {
        const up = await uploadMediaFile(photoInput.files[0], "groups");
        photoURL = up.url;
      }

      const groupRef = await addDoc(collection(db, "groups"), {
        name: groupName,
        photoURL,
        createdBy: currentUser.uid,
        admins: [currentUser.uid],
        members,
        lastMessage: "Group created",
        updatedAt: serverTimestamp(),
        typing: {}
      });

      modal.classList.add("hidden");
      showToast(`Group "${groupName}" created!`);
      openChatRoom({
        groupData: { id: groupRef.id, name: groupName, photoURL, members, admins: [currentUser.uid] },
        currentUser,
        showToast
      });
    } catch (err) {
      showToast(err.message || "Failed to create group");
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "CREATE GROUP";
    }
  };
}

export async function showGroupInfoModal(groupData, allUsers, currentUser, showToast) {
  const modal = document.getElementById("info-modal");
  const title = document.getElementById("info-modal-title");
  const body = document.getElementById("info-modal-body");
  const isAdmin = groupData.admins?.includes(currentUser.uid);

  title.textContent = `${groupData.name} (${groupData.members.length})`;
  body.innerHTML = "";

  groupData.members.forEach((uid) => {
    const member = allUsers.find((u) => u.uid === uid) || { uid, displayName: uid };
    const memberIsAdmin = groupData.admins?.includes(uid);
    const row = document.createElement("div");
    row.className = "setting-row";
    row.innerHTML = `
      <div>
        <strong>${member.displayName || member.phoneNumber}</strong>
        ${memberIsAdmin ? `<span class="badge-pill" style="margin-left:6px;">Admin</span>` : ""}
      </div>
      ${
        isAdmin && uid !== currentUser.uid
          ? `<button class="btn-chip danger-text" data-remove-uid="${uid}">Remove</button>`
          : ""
      }
    `;

    const remBtn = row.querySelector("[data-remove-uid]");
    if (remBtn) {
      remBtn.onclick = async () => {
        await updateDoc(doc(db, "groups", groupData.id), {
          members: arrayRemove(uid),
          admins: arrayRemove(uid)
        });
        showToast("Member removed");
        modal.classList.add("hidden");
      };
    }
    body.appendChild(row);
  });

  // Admin: Add new member dropdown
  if (isAdmin) {
    const nonMembers = allUsers.filter((u) => !groupData.members.includes(u.uid));
    if (nonMembers.length) {
      const addWrap = document.createElement("div");
      addWrap.className = "mt-12";
      addWrap.innerHTML = `
        <select id="add-member-select" class="neon-input">
          ${nonMembers.map((u) => `<option value="${u.uid}">${u.displayName || u.phoneNumber}</option>`).join("")}
        </select>
        <button id="confirm-add-member-btn" class="btn-primary full-width mt-10">ADD MEMBER</button>
      `;
      body.appendChild(addWrap);

      addWrap.querySelector("#confirm-add-member-btn").onclick = async () => {
        const newUid = addWrap.querySelector("#add-member-select").value;
        await updateDoc(doc(db, "groups", groupData.id), {
          members: arrayUnion(newUid)
        });
        showToast("Member added to group");
        modal.classList.add("hidden");
      };
    }
  }

  modal.classList.remove("hidden");
}
