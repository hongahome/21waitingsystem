import React, { useState } from 'react';
import { User, signInWithPopup, signOut } from 'firebase/auth';
import { LogOut, ShieldCheck } from 'lucide-react';
import { auth, googleProvider } from '../firebase';

interface Props {
  user: User | null;
  isAuthorized: boolean;
  roleLabel: string;
}

export const StaffAuthGate: React.FC<Props> = ({ user, isAuthorized, roleLabel }) => {
  const [busy, setBusy] = useState(false);
  const [errMsg, setErrMsg] = useState('');

  const handleLogin = async () => {
    setErrMsg('');
    setBusy(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : '登入失敗，請再試一次');
    } finally {
      setBusy(false);
    }
  };

  if (user && isAuthorized) return null;

  return (
    <div className="mx-auto max-w-md px-4 py-10">
      <div className="rounded-3xl border border-[#E4E0D8] bg-white p-6 shadow-sm text-center">
        <div className="mx-auto h-12 w-12 rounded-2xl bg-[#EFECE6] flex items-center justify-center text-[#C2410C]">
          <ShieldCheck className="w-6 h-6" />
        </div>
        <h2 className="mt-4 text-lg font-bold text-[#1A1917]">{roleLabel}驗證</h2>

        {!user ? (
          <>
            <p className="mt-2 text-sm text-[#68645D] leading-relaxed">
              為保護客人手機號碼等個資與營運安全，請使用授權的店內／老闆 Google 帳號登入。
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={handleLogin}
              className="mt-5 w-full min-h-[50px] rounded-xl bg-[#24211E] text-white text-sm font-semibold hover:bg-[#38332E] disabled:opacity-50"
            >
              {busy ? '登入中...' : '使用 Google 帳號登入'}
            </button>
          </>
        ) : (
          <>
            <p className="mt-2 text-sm text-red-700 leading-relaxed">
              目前登入帳號 <span className="font-mono-num font-semibold">{user.email}</span> 尚未列入員工授權名單。
              請聯絡老闆至後台「參數設定」新增您的 Email，或切換為老闆帳號登入。
            </p>
            <button
              type="button"
              onClick={() => signOut(auth)}
              className="mt-5 w-full min-h-[48px] inline-flex items-center justify-center gap-2 rounded-xl border border-[#D6D1C7] text-sm font-semibold text-[#1A1917]"
            >
              <LogOut className="w-4 h-4" />
              <span>切換其他 Google 帳號</span>
            </button>
          </>
        )}

        {errMsg && <p className="mt-3 text-xs text-red-600">{errMsg}</p>}
      </div>
    </div>
  );
};
