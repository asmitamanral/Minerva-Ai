/* MinervaAI — Firebase Auth + Firestore Cloud Sync (project: minerva-ai-2adaa) */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";
import {
  doc,
  getDoc,
  getFirestore,
  serverTimestamp,
  setDoc,
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyATITcIhopaBJ2z8TjeU2FJdYIvAW6tH4c",
  authDomain: "minerva-ai-2adaa.firebaseapp.com",
  projectId: "minerva-ai-2adaa",
  storageBucket: "minerva-ai-2adaa.firebasestorage.app",
  messagingSenderId: "220432134801",
  appId: "1:220432134801:web:2421dc4ece7b92a7050530",
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

function normalizeUser(user) {
  if (!user) return null;
  return {
    uid: user.uid,
    email: user.email || "",
    display_name: user.displayName || (user.email ? user.email.split("@")[0] : "User"),
    provider: "firebase",
  };
}

window.MinervaFirebase = {
  ready: true,

  onAuthChange(callback) {
    return onAuthStateChanged(auth, (user) => callback(normalizeUser(user)));
  },

  async register(email, password, displayName) {
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    const name = (displayName || email.split("@")[0]).trim();
    if (name) {
      await updateProfile(cred.user, { displayName: name });
    }
    await setDoc(
      doc(db, "users", cred.user.uid),
      { email, display_name: name, created_at: serverTimestamp() },
      { merge: true }
    );
    return normalizeUser({ ...cred.user, displayName: name });
  },

  async login(email, password) {
    const cred = await signInWithEmailAndPassword(auth, email, password);
    return normalizeUser(cred.user);
  },

  async logout() {
    await signOut(auth);
  },

  async loadVault(uid) {
    const snap = await getDoc(doc(db, "users", uid, "vault", "state"));
    if (!snap.exists()) return { incidents: [], reports: [] };
    const data = snap.data() || {};
    return {
      incidents: Array.isArray(data.incidents) ? data.incidents : [],
      reports: Array.isArray(data.reports) ? data.reports : [],
    };
  },

  async saveVault(uid, incidents, reports) {
    await setDoc(
      doc(db, "users", uid, "vault", "state"),
      {
        incidents: Array.isArray(incidents) ? incidents.slice(0, 100) : [],
        reports: Array.isArray(reports) ? reports.slice(0, 100) : [],
        updated_at: serverTimestamp(),
      },
      { merge: true }
    );
  },
};

window.dispatchEvent(new CustomEvent("minerva:firebase-ready"));
