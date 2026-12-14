import React, { useState } from 'react';
import { supabase } from '../supabaseClient';

interface PasswordFormProps {
  email?: string;
  submitLabel: string;
  onSaved: () => void;
}

export default function PasswordForm({ email, submitLabel, onSaved }: PasswordFormProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const password = fields.get('password') as string;
    if (password !== fields.get('confirmation')) {
      setError('The passwords don’t match. Please try again.');
      return;
    }

    setError('');
    setSaving(true);
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) {
        setError(error.message);
        return;
      }
      form.reset();
      onSaved();
    } catch {
      setError('Couldn’t save your password. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="space-y-4" onSubmit={save} onChange={() => setError('')}>
      <input hidden readOnly autoComplete="username" value={email} />
      {['New password', 'Confirm password'].map((label, index) => (
        <label key={label} className="block space-y-1.5">
          <span className="block text-xs font-bold text-charcoal/75 dark:text-text-dark/75">{label}</span>
          <input type="password" name={index ? 'confirmation' : 'password'} autoComplete="new-password"
            placeholder={index ? 'Enter it again' : 'At least 6 characters'} minLength={6} required disabled={saving}
            className="w-full min-h-[48px] px-3.5 py-2.5 text-base sm:text-sm nota-well rounded-xl focus:outline-none transition-all" />
        </label>
      ))}
      {error && <p role="alert" className="text-sm font-medium text-[#B91C1C] dark:text-[#FCA5A5]">{error}</p>}
      <button disabled={saving} type="submit"
        className="w-full min-h-[48px] px-4 py-2.5 text-sm font-semibold nota-keycap-primary rounded-xl cursor-pointer">
        {saving ? 'Saving…' : submitLabel}
      </button>
    </form>
  );
}
