# AG CONNECT — Ambition Guru College Communication Platform

**Connect • Chat • Call**

AG CONNECT is a mobile-first real-time communication web application built for **Ambition Guru College**, featuring a deep black and dark emerald-green neon interface, Firebase Phone OTP Authentication, Cloud Firestore real-time 1-to-1 & group messaging, 24-hour expiring Status updates, Firebase Storage media sharing, and WebRTC audio/video calling.

---

## 1. Firebase Setup Instructions

1. Open the [Firebase Console](https://console.firebase.google.com/) and select your project.
2. **Authentication**:
   - Navigate to **Authentication → Sign-in method → Phone** and enable **Phone** sign-in.
   - Add your hosting domain (and `localhost` for local testing) under **Authentication → Settings → Authorized domains**.
3. **Cloud Firestore**:
   - Create a Firestore database and deploy the security rules below.
4. **Firebase Storage**:
   - Enable Cloud Storage and deploy the storage rules below.
5. **Project Configuration**:
   - Copy your Firebase Web App SDK snippet into `DEFAULT_FIREBASE_CONFIG` inside `firebase.js` (or paste the JSON directly into the built-in configuration prompt on first launch).

---

## 2. Production Firestore Security Rules

Deploy these rules in **Firestore Database → Rules** to protect private chats, user profiles, calls, and groups:

```javascript
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function isSignedIn() {
      return request.auth != null;
    }

    match /users/{userId} {
      allow read: if isSignedIn();
      allow create, update: if isSignedIn() && request.auth.uid == userId;
    }

    match /chats/{chatId} {
      allow read, update: if isSignedIn() && request.auth.uid in resource.data.participants;
      allow create: if isSignedIn() && request.auth.uid in request.resource.data.participants;

      match /messages/{messageId} {
        allow read, create, update, delete: if isSignedIn()
          && request.auth.uid in get(/databases/$(database)/documents/chats/$(chatId)).data.participants;
      }
    }

    match /groups/{groupId} {
      allow read, update: if isSignedIn() && request.auth.uid in resource.data.members;
      allow create: if isSignedIn() && request.auth.uid in request.resource.data.members;

      match /messages/{messageId} {
        allow read, create, update, delete: if isSignedIn()
          && request.auth.uid in get(/databases/$(database)/documents/groups/$(groupId)).data.members;
      }
    }

    match /calls/{callId} {
      allow read, update: if isSignedIn() && request.auth.uid in resource.data.participants;
      allow create: if isSignedIn() && request.auth.uid in request.resource.data.participants;

      match /{candidateCollection}/{candidateId} {
        allow read, create: if isSignedIn()
          && request.auth.uid in get(/databases/$(database)/documents/calls/$(callId)).data.participants;
      }
    }

    match /statuses/{statusId} {
      allow read, update: if isSignedIn();
      allow create: if isSignedIn() && request.resource.data.userId == request.auth.uid;
      allow delete: if isSignedIn() && resource.data.userId == request.auth.uid;
    }
  }
}

