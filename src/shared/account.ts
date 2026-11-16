// The signed-in account, for pages that show it (plan §22.3). No Supabase import here, so the
// library can read it without loading the client when the shared library is off.
import { createContext, useContext } from 'react';

export interface Account {
  email: string;
  name: string;
  admin: boolean;
  /** Songs this account may still add in the rolling 24 hours; huge for the admin. */
  addsLeft: number;
  dailyLimit: number;
  refresh: () => void;
  signOut: () => void;
}

export const AccountContext = createContext<Account | null>(null);

/** The account when the shared library is on and someone is signed in; null otherwise. */
export const useAccount = () => useContext(AccountContext);
