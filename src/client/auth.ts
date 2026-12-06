import { clearWorkspaceLayouts } from '@/lib/ai/workspace-tabs';

export async function signIn(_provider: 'credentials', input: { username: string; password: string; redirect?: boolean }) {
  const csrf = await fetch('/api/auth/csrf').then(response => response.json());
  const response = await fetch('/api/auth/callback/credentials', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({...input,csrfToken:csrf.csrfToken}) });
  if(!response.ok) return { error:'CredentialsSignin' };
  return { error:null };
}
export async function signOut({ callbackUrl='/login' }: {callbackUrl?:string} = {}) {
  const response=await fetch('/api/auth/csrf');
  if(!response.ok) throw new Error('Unable to sign out. Please try again.');
  const csrf=await response.json();
  const result=await fetch('/api/auth/signout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({csrfToken:csrf.csrfToken,callbackUrl})});
  if(!result.ok) throw new Error('Unable to sign out. Please try again.');
  clearWorkspaceLayouts();
  window.location.assign((await result.json()).url);
}
