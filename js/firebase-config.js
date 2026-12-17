// Firebase web app config for Duy Personal Dashboard.
// This config identifies the app; it is not a secret. Security lives in Firebase Auth + Firestore Rules.
// ownerEmails: only these emails can open the data UI. The same list is locked in firestore.rules.
export const firebaseConfig = {
  apiKey: "AIzaSyBp29XKzU96cDY-pVPjN0gMnXTxhJ2h9SE",
  authDomain: "duy-personal-dashboard.firebaseapp.com",
  projectId: "duy-personal-dashboard",
  storageBucket: "duy-personal-dashboard.firebasestorage.app",
  messagingSenderId: "357802323833",
  appId: "1:357802323833:web:5d6d1f4bbf2b3603f649a8",
};

export const ownerEmails = [
  "duy.vu@certifiedinsomnia.com",
];

export const isPlaceholderConfig =
  Object.values(firebaseConfig).some((v) => String(v).includes("REPLACE_ME")) ||
  ownerEmails.some((v) => v.includes("REPLACE_ME"));
