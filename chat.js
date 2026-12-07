
import {
  auth,
  db,
  collection,
  doc,
  addDoc,
  setDoc,
  getDoc,
  query,
  where,
  orderBy,
  onSnapshot,
  serverTimestamp
} from "./firebase.js";

// Create or open a conversation
export async function createChat(otherUserId) {
  if (!auth.currentUser) throw new Error("Login required");
  if (!otherUserId || otherUserId === auth.currentUser.uid) {
    throw new Error("Invalid user");
  }

  const myId = auth.currentUser.uid;

  const members = [myId, otherUserId].sort();
  const chatId = members.join("_");

  const chatRef = doc(db, "chats", chatId);
  const existing = await getDoc(chatRef);

  if (!existing.exists()) {
    await setDoc(chatRef, {
      members,
      createdAt: serverTimestamp(),
      lastMessage: "",
      updatedAt: serverTimestamp()
    });
  }

  return chatId;
}

// Send a text message
export async function sendMessage(chatId, text) {
  if (!auth.currentUser) throw new Error("Login required");

  const message = text.trim();
  if (!message) throw new Error("Message cannot be empty");

  const chatRef = doc(db, "chats", chatId);
  const chatSnapshot = await getDoc(chatRef);

  if (!chatSnapshot.exists()) throw new Error("Chat not found");

  const members = chatSnapshot.data().members || [];

  if (!members.includes(auth.currentUser.uid)) {
    throw new Error("You are not a member of this chat");
  }

  await addDoc(collection(db, "chats", chatId, "messages"), {
    senderId: auth.currentUser.uid,
    text: message,
    type: "text",
    createdAt: serverTimestamp(),
    seenBy: [auth.currentUser.uid]
  });

  const preview = message.slice(0, 100);

  await setDoc(chatRef, {
    lastMessage: preview,
    lastMessageSender: auth.currentUser.uid,
    updatedAt: serverTimestamp()
  }, { merge: true });
}

// Listen to real-time messages
export function listenMessages(chatId, callback) {
  if (!auth.currentUser) throw new Error("Login required");

  const chatRef = doc(db, "chats", chatId);

  const messagesQuery = query(
    collection(db, "chats", chatId, "messages"),
    orderBy("createdAt", "asc")
  );

  let stopMessages = null;

  const stopChat = onSnapshot(chatRef, snapshot => {
    const data = snapshot.data();

    if (!snapshot.exists() ||
        !data?.members?.includes(auth.currentUser.uid)) {
      callback([]);
      return;
    }

    if (!stopMessages) {
      stopMessages = onSnapshot(messagesQuery, messagesSnapshot => {
        callback(messagesSnapshot.docs.map(message => ({
          id: message.id,
          ...message.data()
        })));
      });
    }
  });

  return () => {
    stopChat();
    stopMessages?.();
  };
}

// Mark a message as seen
export async function markMessageSeen(chatId, messageId) {
  if (!auth.currentUser) throw new Error("Login required");

  const messageRef = doc(
    db, "chats", chatId, "messages", messageId
  );

  const messageSnapshot = await getDoc(messageRef);

  if (!messageSnapshot.exists()) return;

  const chatSnapshot = await getDoc(doc(db, "chats", chatId));

  if (!chatSnapshot.exists() ||
      !chatSnapshot.data().members.includes(auth.currentUser.uid)) {
    throw new Error("Not allowed");
  }

  const data = messageSnapshot.data();
  const seenBy = data.seenBy || [];

  if (!seenBy.includes(auth.currentUser.uid)) {
    await setDoc(messageRef, {
      seenBy: [...seenBy, auth.currentUser.uid]
    }, { merge: true });
  }
}
