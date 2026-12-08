import type { AdminUser } from '../../api/admin';
import { roleSchema } from '../../api/schemas';
import type { Role } from '../../types';
import VerifiedBadge from '../../components/VerifiedBadge';
import { useLocale } from '../../localization/LocaleContext';

const roleStyles: Record<string, string> = {
  admin: 'bg-purple-100 text-purple-700',
  seller: 'bg-blue-100 text-blue-700',
  buyer: 'bg-gray-100 text-gray-600',
};

interface Props {
  users: AdminUser[];
  currentUserId: string;
  onRoleChange: (id: string, role: Role) => void;
  onStatusChange: (id: string, status: 'active' | 'banned') => void;
  onVerificationChange: (id: string, verified: boolean) => void;
  verificationPending: boolean;
}

export default function AdminUserList({
  users,
  currentUserId,
  onRoleChange,
  onStatusChange,
  onVerificationChange,
  verificationPending,
}: Props) {
  const { t } = useLocale();
  return (
    <>
      <div className="space-y-3 sm:hidden">
        {users.map((account) => {
          const isSelf = account.id === currentUserId;
          return (
            <article
              key={account.id}
              className="rounded-lg bg-white p-4 shadow-sm"
            >
              <div className="flex items-start justify-between gap-3">
                <UserIdentity account={account} />
                <UserStatus account={account} />
              </div>
              <div className="mt-3">
                <VerificationAction account={account} disabled={isSelf || verificationPending} onChange={onVerificationChange} />
              </div>
              <div className="mt-4 flex items-center justify-between gap-3 border-t pt-3">
                <RoleSelect
                  account={account}
                  disabled={isSelf}
                  onChange={onRoleChange}
                />
                <StatusAction
                  account={account}
                  isSelf={isSelf}
                  onChange={onStatusChange}
                />
              </div>
            </article>
          );
        })}
      </div>

      <div className="hidden overflow-x-auto rounded-lg bg-white shadow-sm sm:block">
        <table className="w-full min-w-[36rem] text-sm">
          <thead className="bg-gray-50 text-left text-gray-600">
            <tr>
              <th className="px-4 py-3">{t('User')}</th>
              <th className="px-4 py-3">{t('Role')}</th>
              <th className="px-4 py-3">{t('Status')}</th>
              <th className="px-4 py-3">{t('Actions')}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {users.map((account) => {
              const isSelf = account.id === currentUserId;
              return (
                <tr key={account.id} className="hover:bg-gray-50">
                  <td className="px-4 py-3">
                    <UserIdentity account={account} />
                  </td>
                  <td className="px-4 py-3">
                    <RoleSelect
                      account={account}
                      disabled={isSelf}
                      onChange={onRoleChange}
                    />
                  </td>
                  <td className="px-4 py-3">
                    <UserStatus account={account} />
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <VerificationAction account={account} disabled={isSelf || verificationPending} onChange={onVerificationChange} />
                      <StatusAction
                        account={account}
                        isSelf={isSelf}
                        onChange={onStatusChange}
                      />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function UserIdentity({ account }: { account: AdminUser }) {
  return (
    <div className="min-w-0">
      <div className="flex items-center gap-2 font-medium text-gray-900">
        <span className="truncate">{account.name}</span>
        <VerifiedBadge verified={account.profile_verified} />
      </div>
      <div className="break-all text-xs text-gray-500">{account.email}</div>
    </div>
  );
}

function VerificationAction({ account, disabled, onChange }: {
  account: AdminUser;
  disabled: boolean;
  onChange: Props['onVerificationChange'];
}) {
  const { t } = useLocale();
  return (
    <button
      type="button"
      aria-label={`${t(account.profile_verified ? 'Revoke verification for' : 'Verify profile for')} ${account.name}`}
      disabled={disabled}
      onClick={() => onChange(account.id, !account.profile_verified)}
      className="rounded-full border border-[var(--market-border)] px-3 py-1.5 text-xs font-medium text-[var(--market-primary)] transition hover:bg-[var(--market-page)] disabled:cursor-not-allowed disabled:opacity-50"
    >
      {t(account.profile_verified ? 'Revoke verification' : 'Verify profile')}
    </button>
  );
}

function RoleSelect({
  account,
  disabled,
  onChange,
}: {
  account: AdminUser;
  disabled: boolean;
  onChange: Props['onRoleChange'];
}) {
  const { t } = useLocale();
  return (
    <select
      aria-label={`${t('Role for')} ${account.name}`}
      value={account.role}
      onChange={(event) =>
        onChange(account.id, roleSchema.parse(event.target.value))
      }
      disabled={disabled}
      className={`max-w-full rounded-full px-2 py-1 text-xs ${roleStyles[account.role] ?? ''} disabled:opacity-60`}
    >
      <option value="buyer">{t('buyer')}</option>
      <option value="seller">{t('seller')}</option>
      <option value="admin">{t('admin')}</option>
    </select>
  );
}

function UserStatus({ account }: { account: AdminUser }) {
  const { t } = useLocale();
  return (
    <span
      className={`shrink-0 rounded-full px-2 py-1 text-xs ${
        account.status === 'banned'
          ? 'bg-red-100 text-red-700'
          : 'bg-green-100 text-green-700'
      }`}
    >
      {t(account.status)}
    </span>
  );
}

function StatusAction({
  account,
  isSelf,
  onChange,
}: {
  account: AdminUser;
  isSelf: boolean;
  onChange: Props['onStatusChange'];
}) {
  const { t } = useLocale();
  if (isSelf) return <span className="text-xs text-gray-400">{t('You')}</span>;

  const nextStatus = account.status === 'banned' ? 'active' : 'banned';
  return (
    <button
      onClick={() => onChange(account.id, nextStatus)}
      className={`whitespace-nowrap hover:underline ${account.status === 'banned' ? 'text-teal-600' : 'text-red-500'}`}
    >
      {t(account.status === 'banned' ? 'Reactivate' : 'Ban')}
    </button>
  );
}
