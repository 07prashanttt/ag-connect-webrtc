
import {
  auth,
  db,
  collection,
  doc,
  addDoc,
  getDoc,
  updateDoc,
  onSnapshot,
  query,
  where,
  serverTimestamp
} from "./firebase.js";

const ICE_SERVERS = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" }
  ]
};

function createPeer(onRemoteStream) {
  const peer = new RTCPeerConnection(ICE_SERVERS);

  peer.ontrack = (event) => {
    if (onRemoteStream) {
      onRemoteStream(event.streams[0]);
    }
  };

  return peer;
}

// Start an outgoing voice or video call
export async function startCall({
  calleeId,
  callType = "audio",
  onRemoteStream,
  onStatus
}) {
  if (!auth.currentUser) throw new Error("Login required");
  if (!calleeId) throw new Error("Receiver ID required");

  const uid = auth.currentUser.uid;

  const localStream = await navigator.mediaDevices.getUserMedia({
    audio: true,
    video: callType === "video"
  });

  const peer = createPeer(onRemoteStream);

  localStream.getTracks().forEach(track => {
    peer.addTrack(track, localStream);
  });

  const callRef = await addDoc(collection(db, "calls"), {
    callerId: uid,
    calleeId,
    callType,
    status: "ringing",
    offer: null,
    answer: null,
    createdAt: serverTimestamp()
  });

  const callId = callRef.id;
  const pendingCandidates = [];
  let remoteDescriptionReady = false;

  peer.onicecandidate = async (event) => {
    if (event.candidate) {
      await addDoc(
        collection(db, "calls", callId, "callerCandidates"),
        event.candidate.toJSON()
      );
    }
  };

  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);

  await updateDoc(callRef, {
    offer: {
      type: offer.type,
      sdp: offer.sdp
    }
  });

  const stopCandidates = onSnapshot(
    collection(db, "calls", callId, "calleeCandidates"),
    async snapshot => {
      for (const change of snapshot.docChanges()) {
        if (change.type !== "added") continue;

        const candidate = new RTCIceCandidate(change.doc.data());

        if (remoteDescriptionReady) {
          await peer.addIceCandidate(candidate);
        } else {
          pendingCandidates.push(candidate);
        }
      }
    }
  );

  const stopCall = onSnapshot(callRef, async snapshot => {
    const data = snapshot.data();
    if (!data) return;

    if (data.answer && !peer.currentRemoteDescription) {
      await peer.setRemoteDescription(
        new RTCSessionDescription(data.answer)
      );

      remoteDescriptionReady = true;

      for (const candidate of pendingCandidates) {
        await peer.addIceCandidate(candidate);
      }

      pendingCandidates.length = 0;
    }

    if (data.status && onStatus) {
      onStatus(data.status);
    }
  });

  return {
    callId,
    localStream,
    peerConnection: peer,
    stopListeners: () => {
      stopCandidates();
      stopCall();
    }
  };
}

// Listen for incoming calls
export function listenForIncomingCalls(callback) {
  if (!auth.currentUser) throw new Error("Login required");

  const q = query(
    collection(db, "calls"),
    where("calleeId", "==", auth.currentUser.uid)
  );

  return onSnapshot(q, snapshot => {
    snapshot.docChanges().forEach(change => {
      if (change.type === "added" || change.type === "modified") {
        const call = change.doc.data();

        if (call.status === "ringing") {
          callback({
            callId: change.doc.id,
            ...call
          });
        }
      }
    });
  });
}

// Answer an incoming voice or video call
export async function answerCall({
  callId,
  onRemoteStream,
  onStatus
}) {
  if (!auth.currentUser) throw new Error("Login required");

  const callRef = doc(db, "calls", callId);
  const callSnapshot = await getDoc(callRef);

  if (!callSnapshot.exists()) {
    throw new Error("Call not found");
  }

  const callData = callSnapshot.data();

  if (callData.calleeId !== auth.currentUser.uid) {
    throw new Error("You are not allowed to answer this call");
  }

  if (!callData.offer) {
    throw new Error("Call offer is not ready");
  }

  const localStream = await navigator.mediaDevices.getUserMedia({
    audio: true,
    video: callData.callType === "video"
  });

  const peer = createPeer(onRemoteStream);

  localStream.getTracks().forEach(track => {
    peer.addTrack(track, localStream);
  });

  const pendingCandidates = [];
  let remoteDescriptionReady = false;

  peer.onicecandidate = async event => {
    if (event.candidate) {
      await addDoc(
        collection(db, "calls", callId, "calleeCandidates"),
        event.candidate.toJSON()
      );
    }
  };

  await peer.setRemoteDescription(
    new RTCSessionDescription(callData.offer)
  );

  remoteDescriptionReady = true;

  const stopCandidates = onSnapshot(
    collection(db, "calls", callId, "callerCandidates"),
    async snapshot => {
      for (const change of snapshot.docChanges()) {
        if (change.type !== "added") continue;

        const candidate = new RTCIceCandidate(change.doc.data());

        if (remoteDescriptionReady) {
          await peer.addIceCandidate(candidate);
        } else {
          pendingCandidates.push(candidate);
        }
      }
    }
  );

  const answer = await peer.createAnswer();
  await peer.setLocalDescription(answer);

  await updateDoc(callRef, {
    answer: {
      type: answer.type,
      sdp: answer.sdp
    },
    status: "connected"
  });

  const stopCall = onSnapshot(callRef, snapshot => {
    const data = snapshot.data();

    if (data?.status && onStatus) {
      onStatus(data.status);
    }
  });

  return {
    callId,
    localStream,
    peerConnection: peer,
    stopListeners: () => {
      stopCandidates();
      stopCall();
    }
  };
}

// End a call and release camera/microphone
export async function endCall(call) {
  if (!call) return;

  call.stopListeners?.();

  call.peerConnection?.close();

  call.localStream?.getTracks().forEach(track => {
    track.stop();
  });

  if (call.callId) {
    await updateDoc(doc(db, "calls", call.callId), {
      status: "ended"
    });
  }
}
