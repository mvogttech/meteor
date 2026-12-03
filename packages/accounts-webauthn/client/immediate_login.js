import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';
import { callMethod, withCallback } from './util.js';
import { callLoginMethod } from './orchestration.js';
import { normalizeWebAuthnError } from './errors.js';

/**
 * @summary Whether the browser supports Immediate UI mode, which offers the
 * passkeys and saved passwords of this site in one dialog without leaving the
 * page. Returns a Promise.
 * @locus Client
 * @returns {Promise<Boolean>}
 * @importFromPackage accounts-base
 */
Accounts.isWebAuthnImmediateUISupported = async () => {
  try {
    const capabilities =
      await window.PublicKeyCredential?.getClientCapabilities?.();
    return capabilities?.immediateGet === true;
  } catch {
    return false;
  }
};

/**
 * @summary Offer the passkeys, and the passwords saved in the browser, that
 * the user has for this site, in one browser dialog that does not leave the
 * page (Immediate UI mode). Call it from a click handler, for example on a
 * "Sign in" link. Resolves with `null`, without showing any dialog, when the
 * browser does not support the mode or has no credentials for this site, and
 * also when the user dismisses the dialog: send the user to the sign-in page
 * then. Returns a Promise.
 * @locus Client
 * @param {Object} [options]
 * @param {Boolean} [options.password] Also offer saved passwords. Defaults to
 *   `true` when `accounts-password` is used. With `passwordlessLogin: false`,
 *   only saved passwords are offered. A chosen password logs in through
 *   `Meteor.loginWithPasswordAsync`, so a user with a second factor gets its
 *   error, such as `no-2fa-code`.
 * @returns {Promise<Object|null>} Resolves with the login details, or `null`.
 *   Rejects when the chosen credential cannot log in.
 * @importFromPackage meteor
 */
Meteor.loginWithImmediateUIAsync = async ({
  password = typeof Meteor.loginWithPasswordAsync === 'function',
} = {}) => {
  if (!(await Accounts.isWebAuthnImmediateUISupported())) {
    return null;
  }
  let publicKey;
  try {
    const optionsJSON = await callMethod(
      'generateWebAuthnAuthenticationOptions',
      { mode: 'login' }
    );
    // @simplewebauthn/browser cannot pass `uiMode` or `password`. Every
    // browser with Immediate UI mode has the JSON helpers used here.
    publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(optionsJSON);
  } catch (error) {
    // With `passwordlessLogin: false`, offer saved passwords only.
    if (error?.error !== 'webauthn-passwordless-disabled' || !password) {
      throw error;
    }
  }
  let credential;
  try {
    credential = await navigator.credentials.get({
      password,
      publicKey,
      uiMode: 'immediate',
    });
  } catch (error) {
    // No credentials for this site, the user dismissed the dialog, a private
    // window, or no authenticator that can answer.
    if (['NotAllowedError', 'NotSupportedError'].includes(error?.name)) {
      return null;
    }
    throw normalizeWebAuthnError(error);
  }
  if (!credential) {
    return null;
  }
  if (credential.type === 'password') {
    return Meteor.loginWithPasswordAsync(credential.id, credential.password);
  }
  return callLoginMethod([{ webauthn: credential.toJSON() }]);
};

/**
 * @summary Offer the passkeys and saved passwords of this site in one browser
 * dialog that does not leave the page (Immediate UI mode). See
 * `Meteor.loginWithImmediateUIAsync`.
 * @locus Client
 * @param {Object} [options]
 * @param {Boolean} [options.password] Also offer saved passwords.
 * @param {Function} [callback] Called with `(error, loginDetails)`;
 *   `loginDetails` is `null` when there was nothing to log in with.
 * @importFromPackage meteor
 */
Meteor.loginWithImmediateUI = withCallback(Meteor.loginWithImmediateUIAsync);
