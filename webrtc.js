// webrtc.js — Real-Time Audio & Video Calling with Firestore Signaling + STUN/TURN
import {
  db,
  collection,
  doc,
  setDoc,
  getDoc,
  addDoc,
  updateDoc,
  query,
  where,
  orderBy,
  onSnapshot,
  serverTimestamp
} from "./firebase.js";

/**
 * Production ICE Servers configuration.
 * Includes Google STUN servers AND configurable TURN relay servers for symmetric NAT / cellular traversal.
 */
const ICE_SERVERS = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    {
      // Replace with your production Coturn / Metered / Twilio TURN credentials
      urls: [
        "turn:openrelay.metered.ca:80",
        "turn:openrelay.metered.ca:443",
        "turns:openrelay.metered.ca:443?transport=tcp"
      ],
      username: "openrelayproject",
      credential: "openrelayproject"
    }
  ],
  iceCandidatePoolSize: 10
};

let peerConnection = null;
let localStream = null;
let remoteStream = null;
let activeCallId = null;
let callDocUnsub = null;
let remoteCandidatesUnsub = null;
let timerInterval = null;
let callSeconds = 0;
let isVideoCall = false;
let currentFacingMode = "user";

/**
 * Listen for incoming calls addressed to the current user
 */
export function listenForIncomingCalls(currentUser, onIncomingCall) {
  const q = query(
    collection(db, "calls"),
    where("receiverId", "==", currentUser.uid),
    where("status", "==", "ringing")
  );

  return onSnapshot(q, (snapshot) => {
    snapshot.docChanges().forEach((change) => {
      if (change.type === "added" && !activeCallId) {
        const callData = { id: change.doc.id, ...change.doc.data() };
        onIncomingCall(callData);
      }
    });
  });
}

/**
 * Listen to user's call history (both outgoing and incoming)
 */
export function listenToCallHistory(currentUser, onUpdate) {
  const q = query(
    collection(db, "calls"),
    where("participants", "array-contains", currentUser.uid),
    orderBy("createdAt", "desc")
  );

  return onSnapshot(q, (snap) => {
    const calls = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    onUpdate(calls);
  });
}

/**
 * Start an Outgoing Voice or Video Call
 */
export async function initiateOutgoingCall({ currentUser, peerUser, video = false, showToast }) {
  try {
    isVideoCall = video;
    await setupLocalMedia(video);

    const callRef = doc(collection(db, "calls"));
    activeCallId = callRef.id;

    showCallOverlay({
      peerName: peerUser.displayName || peerUser.phoneNumber,
      peerAvatar: peerUser.photoURL,
      statusText: "Calling...",
      isIncoming: false,
      video
    });

    createPeerConnection(callRef, "callerCandidates");

    const offer = await peerConnection.createOffer();
    await peerConnection.setLocalDescription(offer);

    await setDoc(callRef, {
      callerId: currentUser.uid,
      callerName: currentUser.displayName || currentUser.phoneNumber,
      callerAvatar: currentUser.photoURL || "",
      receiverId: peerUser.uid,
      receiverName: peerUser.displayName || peerUser.phoneNumber,
      receiverAvatar: peerUser.photoURL || "",
      participants: [currentUser.uid, peerUser.uid],
      type: video ? "video" : "audio",
      status: "ringing",
      offer: { type: offer.type, sdp: offer.sdp },
      createdAt: serverTimestamp()
    });

    // Listen for Receiver's SDP Answer & Call End
    callDocUnsub = onSnapshot(callRef, async (snap) => {
      const data = snap.data();
      if (!data) return;

      if (data.status === "rejected" || data.status === "ended") {
        showToast(data.status === "rejected" ? "Call declined" : "Call ended");
        cleanupCall();
        return;
      }

      if (data.answer && !peerConnection.currentRemoteDescription) {
        document.getElementById("call-status-text").textContent = "Connecting...";
        await peerConnection.setRemoteDescription(new RTCSessionDescription(data.answer));
        startCallTimer();
      }
    });

    // Listen for Receiver's ICE Candidates
    remoteCandidatesUnsub = onSnapshot(collection(callRef, "calleeCandidates"), (snap) => {
      snap.docChanges().forEach((change) => {
        if (change.type === "added" && peerConnection) {
          peerConnection.addIceCandidate(new RTCIceCandidate(change.doc.data())).catch(() => {});
        }
      });
    });
  } catch (err) {
    showToast(`Call failed: ${err.message}`);
    cleanupCall();
  }
}

/**
 * Display Incoming Call Screen
 */
export function presentIncomingCallUI(callData, showToast) {
  activeCallId = callData.id;
  isVideoCall = callData.type === "video";

  showCallOverlay({
    peerName: callData.callerName,
    peerAvatar: callData.callerAvatar,
    statusText: isVideoCall ? "Incoming Video Call..." : "Incoming Voice Call...",
    isIncoming: true,
    video: isVideoCall
  });

  const callRef = doc(db, "calls", callData.id);
  callDocUnsub = onSnapshot(callRef, (snap) => {
    const data = snap.data();
    if (!data || data.status === "ended" || data.status === "missed") {
      cleanupCall();
    }
  });

  document.getElementById("accept-call-btn").onclick = () => acceptIncomingCall(callData, showToast);
  document.getElementById("reject-call-btn").onclick = () => rejectIncomingCall(callData.id);
}

/**
 * Accept Incoming Call & Send SDP Answer
 */
async function acceptIncomingCall(callData, showToast) {
  try {
    document.getElementById("incoming-call-controls").classList.add("hidden");
    document.getElementById("active-call-controls").classList.remove("hidden");
    document.getElementById("call-status-text").textContent = "Connecting...";

    await setupLocalMedia(isVideoCall);
    const callRef = doc(db, "calls", callData.id);
    createPeerConnection(callRef, "calleeCandidates");

    await peerConnection.setRemoteDescription(new RTCSessionDescription(callData.offer));
    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);

    await updateDoc(callRef, {
      status: "connected",
      answer: { type: answer.type, sdp: answer.sdp }
    });

    remoteCandidatesUnsub = onSnapshot(collection(callRef, "callerCandidates"), (snap) => {
      snap.docChanges().forEach((change) => {
        if (change.type === "added" && peerConnection) {
          peerConnection.addIceCandidate(new RTCIceCandidate(change.doc.data())).catch(() => {});
        }
      });
    });

    startCallTimer();
  } catch (err) {
    showToast(`Unable to answer: ${err.message}`);
    cleanupCall();
  }
}

async function rejectIncomingCall(callId) {
  await updateDoc(doc(db, "calls", callId), { status: "rejected" }).catch(() => {});
  cleanupCall();
}

export async function endCurrentCall() {
  if (activeCallId) {
    await updateDoc(doc(db, "calls", activeCallId), {
      status: "ended",
      durationSec: callSeconds
    }).catch(() => {});
  }
  cleanupCall();
}

async function setupLocalMedia(video) {
  localStream = await navigator.mediaDevices.getUserMedia({
    audio: true,
    video: video ? { facingMode: currentFacingMode } : false
  });
  const localVideo = document.getElementById("local-video");
  localVideo.srcObject = localStream;
  localVideo.classList.toggle("hidden", !video);
}

function createPeerConnection(callRef, localCandidatesCollection) {
  peerConnection = new RTCPeerConnection(ICE_SERVERS);
  remoteStream = new MediaStream();

  const remoteVideo = document.getElementById("remote-video");
  remoteVideo.srcObject = remoteStream;

  localStream.getTracks().forEach((track) => {
    peerConnection.addTrack(track, localStream);
  });

  peerConnection.ontrack = (event) => {
    event.streams[0].getTracks().forEach((track) => {
      remoteStream.addTrack(track);
    });
    if (isVideoCall) {
      document.getElementById("call-peer-card").classList.add("hidden");
    }
  };

  peerConnection.onicecandidate = (event) => {
    if (event.candidate) {
      addDoc(collection(callRef, localCandidatesCollection), event.candidate.toJSON()).catch(() => {});
    }
  };

  peerConnection.onconnectionstatechange = () => {
    if (["disconnected", "failed", "closed"].includes(peerConnection.connectionState)) {
      cleanupCall();
    }
  };
}

function showCallOverlay({ peerName, peerAvatar, statusText, isIncoming, video }) {
  const overlay = document.getElementById("call-screen");
  overlay.classList.remove("hidden");
  document.getElementById("call-peer-card").classList.remove("hidden");
  document.getElementById("call-peer-name").textContent = peerName;
  document.getElementById("call-peer-avatar").src =
    peerAvatar || `https://ui-avatars.com/api/?name=${encodeURIComponent(peerName)}&background=064e3b&color=22c55e`;
  document.getElementById("call-status-text").textContent = statusText;
  document.getElementById("call-timer").classList.add("hidden");

  document.getElementById("incoming-call-controls").classList.toggle("hidden", !isIncoming);
  document.getElementById("active-call-controls").classList.toggle("hidden", isIncoming);
  document.getElementById("toggle-cam-btn").classList.toggle("hidden", !video);
  document.getElementById("switch-cam-btn").classList.toggle("hidden", !video);

  bindInCallHardwareButtons();
}

function bindInCallHardwareButtons() {
  const micBtn = document.getElementById("toggle-mic-btn");
  const camBtn = document.getElementById("toggle-cam-btn");
  const switchBtn = document.getElementById("switch-cam-btn");
  const speakerBtn = document.getElementById("toggle-speaker-btn");
  const endBtn = document.getElementById("end-call-btn");

  micBtn.onclick = () => {
    if (!localStream) return;
    const audioTrack = localStream.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.enabled = !audioTrack.enabled;
      micBtn.classList.toggle("active-state", !audioTrack.enabled);
    }
  };

  camBtn.onclick = () => {
    if (!localStream) return;
    const videoTrack = localStream.getVideoTracks()[0];
    if (videoTrack) {
      videoTrack.enabled = !videoTrack.enabled;
      camBtn.classList.toggle("active-state", !videoTrack.enabled);
    }
  };

  switchBtn.onclick = async () => {
    if (!localStream || !isVideoCall || !peerConnection) return;
    currentFacingMode = currentFacingMode === "user" ? "environment" : "user";
    const newStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: currentFacingMode }
    });
    const newVideoTrack = newStream.getVideoTracks()[0];
    const sender = peerConnection.getSenders().find((s) => s.track?.kind === "video");
    if (sender) await sender.replaceTrack(newVideoTrack);

    localStream.getVideoTracks()[0].stop();
    localStream.removeTrack(localStream.getVideoTracks()[0]);
    localStream.addTrack(newVideoTrack);
    document.getElementById("local-video").srcObject = localStream;
  };

  speakerBtn.onclick = () => {
    speakerBtn.classList.toggle("active-state");
    const remoteVideo = document.getElementById("remote-video");
    remoteVideo.volume = remoteVideo.volume === 1 ? 0.5 : 1;
  };

  endBtn.onclick = endCurrentCall;
}

function startCallTimer() {
  callSeconds = 0;
  const statusEl = document.getElementById("call-status-text");
  const timerEl = document.getElementById("call-timer");
  statusEl.textContent = "Connected";
  timerEl.classList.remove("hidden");

  clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    callSeconds += 1;
    const mins = String(Math.floor(callSeconds / 60)).padStart(2, "0");
    const secs = String(callSeconds % 60).padStart(2, "0");
    timerEl.textContent = `${mins}:${secs}`;
  }, 1000);
}

export function cleanupCall() {
  clearInterval(timerInterval);
  if (callDocUnsub) callDocUnsub();
  if (remoteCandidatesUnsub) remoteCandidatesUnsub();
  callDocUnsub = null;
  remoteCandidatesUnsub = null;

  if (localStream) {
    localStream.getTracks().forEach((t) => t.stop());
    localStream = null;
  }
  if (peerConnection) {
    peerConnection.close();
    peerConnection = null;
  }

  activeCallId = null;
  document.getElementById("call-screen").classList.add("hidden");
  document.getElementById("remote-video").srcObject = null;
  document.getElementById("local-video").srcObject = null;
}
