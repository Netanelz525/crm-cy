// Clerk's migration importer stores the source user ID in externalId. This field
// is controlled by the Backend API; never accept a legacy ID from client metadata
// or infer ownership from an email address.
export function appUserIdForClerkUser(user, { legacyIdsEnabled = false } = {}) {
  if (!user?.id) return '';
  if (!legacyIdsEnabled) return user.id;
  return /^user_[A-Za-z0-9]+$/.test(user.externalId || '') ? user.externalId : user.id;
}
