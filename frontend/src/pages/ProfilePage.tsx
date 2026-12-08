import { useRef, useState } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { profileApi } from '../api/profile';
import { queryKeys } from '../api/queryKeys';
import { useAuth } from '../auth/AuthContext';
import { ROUTES } from '../constants/routes';
import { getErrorMessage } from '../utils/errors';
import Avatar from '../components/Avatar';
import VerifiedBadge from '../components/VerifiedBadge';
import ProfileEditor from '../components/ProfileEditor';
import type { AccountProfile, Profile } from '../types';
import { useLocale } from '../localization/LocaleContext';

const buttonClass =
  'inline-flex min-h-11 items-center justify-center rounded-full bg-[var(--market-primary)] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[var(--market-primary-hover)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--market-primary)]/20 disabled:opacity-50';

export default function ProfilePage() {
  const { user } = useAuth();
  const { locale, t } = useLocale();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);
  const [photoError, setPhotoError] = useState('');
  const accountKey = queryKeys.accountProfile(user?.sub);
  const { data: profile, isLoading, isError, refetch } = useQuery({
    queryKey: accountKey,
    queryFn: ({ signal }) => profileApi.me(signal),
    enabled: !!user,
  });

  function onSaved(updated: AccountProfile) {
    qc.setQueryData(accountKey, updated);
    qc.setQueryData(queryKeys.profile(updated.id), toPublicProfile(updated));
    void qc.invalidateQueries({ queryKey: ['members'] });
    setEditing(false);
  }

  const uploadAvatar = useMutation({
    mutationFn: (file: File) => profileApi.uploadAvatar(file),
    onSuccess: (updated) => {
      qc.setQueryData(queryKeys.profile(updated.id), updated);
      qc.setQueryData<AccountProfile>(accountKey, (current) =>
        current ? { ...current, avatar_url: updated.avatar_url } : current,
      );
      void qc.invalidateQueries({ queryKey: ['members'] });
      toast.success(t('Avatar updated'));
    },
    onError: (err) => toast.error(t(getErrorMessage(err, t('Avatar upload failed')))),
  });

  if (!user) return <Navigate to={ROUTES.login} replace />;
  if (isError)
    return (
      <div role="alert" className="mx-auto max-w-3xl rounded-2xl border border-red-200 bg-red-50 p-5 text-red-700">
        {t('Failed to load profile.')} {' '}
        <button onClick={() => void refetch()} className="font-semibold underline">
          {t('Retry')}
        </button>
      </div>
    );
  if (isLoading || !profile)
    return <p role="status" className="text-gray-500">{t('Loading profile...')}</p>;

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-7 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-[0.14em] text-[var(--market-primary)]">{t('Your account')}</p>
          <h1 className="text-3xl font-semibold tracking-tight text-[var(--market-ink)] sm:text-4xl">{t('My profile')}</h1>
          <p className="mt-2 text-sm text-gray-500">{t('A little about you and the pieces you love.')}</p>
        </div>
        <Link to={ROUTES.seller(profile.id)} className="text-sm font-medium text-[var(--market-primary)] hover:underline">{t('View my shop')} &rarr;</Link>
      </div>

      <section className="rounded-2xl border border-[var(--market-border)] bg-white p-5 shadow-sm sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--market-border)] pb-6">
          <div className="flex min-w-0 items-center gap-4">
            <div className="shrink-0">
              <Avatar url={profile.avatar_url} name={profile.name} size="lg" />
            </div>
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-xl font-semibold text-[var(--market-ink)]">
                <span className="min-w-0 break-words">{profile.name}</span>
                <VerifiedBadge verified={profile.profile_verified} />
              </h2>
              <p className="mt-1 text-sm text-gray-500">{profile.username ? `@${profile.username}` : t('No username set')}</p>
              <p className="mt-2 text-xs text-gray-500">
                {t('Member since {date}', { date: new Date(profile.created_at).toLocaleDateString(locale, { month: 'long', year: 'numeric' }) })}
              </p>
              {editing && (
                <div className="mt-3">
                  <button
                    type="button"
                    onClick={() => photoInput.current?.click()}
                    disabled={uploadAvatar.isPending}
                    className="rounded-full border border-[var(--market-border)] px-3 py-1.5 text-xs font-semibold text-[var(--market-primary)] transition hover:bg-[var(--market-primary-soft)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--market-primary)]/15 disabled:opacity-50"
                  >
                    {uploadAvatar.isPending ? t('Uploading...') : t('Change photo')}
                  </button>
                  <p className="mt-1.5 text-xs text-gray-500">{t('Image up to 2 MB. Saved immediately.')}</p>
                </div>
              )}
            </div>
          </div>
          {!editing && <button onClick={() => setEditing(true)} className={buttonClass}>{t('Edit profile')}</button>}
        </div>

        {editing ? (
          <>
            <input
              ref={photoInput}
              type="file"
              accept="image/*"
              aria-label={t('Profile photo')}
              className="hidden"
              disabled={uploadAvatar.isPending}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (!file) return;
                setPhotoError('');
                if (!file.type.startsWith('image/')) {
                  setPhotoError(t('Please select an image.'));
                  return;
                }
                if (file.size > 2 * 1024 * 1024) {
                  setPhotoError(t('Image must be at most 2 MB.'));
                  return;
                }
                uploadAvatar.mutate(file);
              }}
            />
            {photoError && <p role="alert" className="mt-3 text-sm text-red-700">{photoError}</p>}
            <ProfileEditor key={profile.id} profile={profile} onSaved={onSaved} onCancel={() => setEditing(false)} uploading={uploadAvatar.isPending} />
          </>
        ) : (
          <>
            <section className="mt-6 rounded-xl bg-[var(--market-page)] p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[var(--market-ink)]">{t('Contact details')}</h3>
                <span className="rounded-full bg-white px-2.5 py-1 text-xs font-medium text-gray-500">{t('Only visible to you')}</span>
              </div>
              <dl className="mt-4 grid gap-4 sm:grid-cols-2">
              {([
                ['Email', profile.email],
                ['Phone number', profile.phone || t('Not set')],
              ] as const).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs font-medium text-gray-500">{t(label)}</dt>
                  <dd className="mt-1 break-words text-sm font-medium text-[var(--market-ink)]">{value}</dd>
                </div>
              ))}
              </dl>
            </section>
            <div className="mt-6">
              <h3 className="text-sm font-semibold text-[var(--market-ink)]">{t('Location')}</h3>
              <p className="mt-2 text-sm text-gray-600">{profile.location || t('No location added yet.')}</p>
            </div>
            <div className="mt-5 border-t border-[var(--market-border)] pt-5">
              <h3 className="text-sm font-semibold text-[var(--market-ink)]">{t('Short bio')}</h3>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 text-gray-600">{profile.bio || t('Tell the community a little about yourself.')}</p>
              <p className="mt-5 text-xs text-gray-500">{t('Your name, username, photo, and bio appear on your public profile.')}</p>
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function toPublicProfile(profile: AccountProfile): Profile {
  return { id: profile.id, name: profile.name, username: profile.username, profile_verified: profile.profile_verified, avatar_url: profile.avatar_url, bio: profile.bio, created_at: profile.created_at };
}
