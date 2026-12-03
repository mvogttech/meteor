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

const getCredential = (password, publicKey) =>
  navigator.credentials.get({ password, publicKey, uiMode: 'immediate' });

// Chrome's user activation from the click lasts about 5 s; a challenge that
// arrives later cannot open the dialog.
const CHALLENGE_DEADLINE_MS = 5000;

async function signIn({ password = true }) {
  // A saved password can only log in through accounts-password.
  password =
    Boolean(password) && typeof Meteor.loginWithPasswordAsync === 'function';
  // While disconnected the challenge would wait for the reconnection and
  // outlive the click.
  if (
    !Accounts.connection.status().connected ||
    !(await Accounts.isWebAuthnImmediateUISupported())
  ) {
    return null;
  }
  let publicKey;
  try {
    // @simplewebauthn/browser cannot pass `uiMode` or `password`. Every
    // browser with Immediate UI mode has the JSON helpers used here.
    // A connection that drops while the challenge is on its way would
    // otherwise hold every later click too.
    let timer;
    const optionsJSON = await Promise.race([
      callMethod('generateWebAuthnAuthenticationOptions', { mode: 'login' }),
      new Promise(resolve => {
        timer = setTimeout(resolve, CHALLENGE_DEADLINE_MS, null);
      }),
    ]).finally(() => clearTimeout(timer));
    if (!optionsJSON) {
      return null;
    }
    publicKey = PublicKeyCredential.parseRequestOptionsFromJSON(optionsJSON);
  } catch (error) {
    // With `passwordlessLogin: false`, offer saved passwords only.
    if (error?.error !== 'webauthn-passwordless-disabled') {
      throw normalizeWebAuthnError(error);
    }
    if (!password) {
      return null;
    }
  }
  let credential;
  try {
    credential = await getCredential(password, publicKey).catch(error => {
      // No authenticator can answer for passkeys: offer saved passwords
      // alone. The request does not consume the click's activation.
      if (error?.name === 'NotSupportedError' && publicKey && password) {
        return getCredential(true);
      }
      throw error;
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
}

// The browser allows one request at a time, so a second click joins the first.
let pending = null;

/**
 * @summary Offer the passkeys, and the passwords saved in the browser, that
 * the user has for this site, in one browser dialog that does not leave the
 * page (Immediate UI mode). Call it first in a click handler, for example on
 * a "Sign in" link. Resolves with `null`, without showing any dialog, when the
 * browser does not support the mode, has no credentials for this site, or the
 * server does not answer in time, and also when the user dismisses the
 * dialog: send the user to the sign-in page then. A call made while one is
 * pending returns the same Promise.
 * @locus Client
 * @param {Object} [options]
 * @param {Boolean} [options.password] Also offer saved passwords. Defaults to
 *   `true`; always `false` without `accounts-password`. With
 *   `passwordlessLogin: false`, only saved passwords are offered. A chosen
 *   password logs in through `Meteor.loginWithPasswordAsync`, so a user with a
 *   second factor gets its error, such as `no-2fa-code`.
 * @returns {Promise<Object|null>} Resolves with the login details, or `null`.
 *   Rejects when the chosen credential cannot log in.
 * @importFromPackage meteor
 */
Meteor.loginWithImmediateUIAsync = options =>
  (pending ??= signIn(options ?? {}).finally(() => {
    pending = null;
  }));

/**
 * @summary Offer the passkeys and saved passwords of this site in one browser
 * dialog that does not leave the page (Immediate UI mode). See
 * `Meteor.loginWithImmediateUIAsync`.
 * @function
 * @locus Client
 * @param {Object} [options]
 * @param {Boolean} [options.password] Also offer saved passwords.
 * @param {Function} [callback] Called with `(error, loginDetails)`;
 *   `loginDetails` is `null` when there was nothing to log in with.
 * @importFromPackage meteor
 */
Meteor.loginWithImmediateUI = withCallback(Meteor.loginWithImmediateUIAsync);
