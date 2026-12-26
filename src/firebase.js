import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

// Firebase web config is public by design. Firestore access is restricted by
// firestore.rules to accounts listed in the private admins collection.
const firebaseConfig = {
  apiKey: 'AIzaSyBYUD0OHcUb_5kFDqnSU95DDCU8CZ4ZJ9s',
  authDomain: 'kke-factory-stock.firebaseapp.com',
  projectId: 'kke-factory-stock',
  storageBucket: 'kke-factory-stock.firebasestorage.app',
  messagingSenderId: '447962458075',
  appId: '1:447962458075:web:aff2bde97448c815b4e9fe'
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);
