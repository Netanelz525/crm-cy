import test from 'node:test';
import assert from 'node:assert/strict';
import {appUserIdForClerkUser} from '../lib/clerk-identity.mjs';

test('migrated accounts retain their CRM ID; new users retain their Clerk ID', () => {
  assert.equal(appUserIdForClerkUser({id:'user_new',externalId:'user_existing'}, {legacyIdsEnabled:true}),'user_existing');
  assert.equal(appUserIdForClerkUser({id:'user_new'}),'user_new');
  assert.equal(appUserIdForClerkUser({id:'user_new',externalId:'user_existing'}),'user_new');
  assert.equal(appUserIdForClerkUser(null),'');
});
test('client metadata and unrelated external identifiers cannot select a CRM account', () => {
  for (const externalId of ['', 'customer-id', 'user_old/../admin', 'user_old\n']) {
    assert.equal(appUserIdForClerkUser({id:'user_new',externalId,unsafeMetadata:{externalId:'user_admin'}}, {legacyIdsEnabled:true}),'user_new');
  }
});
