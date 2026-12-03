import { Meteor } from 'meteor/meteor';
import { Accounts } from 'meteor/accounts-base';

/**
 * Runs `fn` with `window.PublicKeyCredential` removed, so the browser reports
 * no WebAuthn support.
 * @param {Function} fn
 * @returns {Promise<void>}
 */
const withoutWebAuthn = async fn => {
  const descriptor = Object.getOwnPropertyDescriptor(window, 'PublicKeyCredential');
  Object.defineProperty(window, 'PublicKeyCredential', {
    value: undefined,
    configurable: true,
    writable: true,
  });
  try {
    await fn();
  } finally {
    if (descriptor) {
      Object.defineProperty(window, 'PublicKeyCredential', descriptor);
    } else {
      delete window.PublicKeyCredential;
    }
  }
};

/**
 * Asserts that a promise rejects with the given error code.
 * @param {Object} test
 * @param {Promise} promise
 * @param {String} code
 * @returns {Promise<void>}
 */
const rejectsWithCode = (test, promise, code) =>
  promise.then(
    () => test.fail({ message: `expected rejection with ${code}` }),
    error => test.equal(error.error, code)
  );

Tinytest.add('accounts-webauthn - client - public API is defined', test => {
  [
    Meteor.loginWithWebAuthn,
    Meteor.loginWithWebAuthnAsync,
    Meteor.loginWithImmediateUI,
    Meteor.loginWithImmediateUIAsync,
    Meteor.loginWithPasswordAndWebAuthn,
    Meteor.loginWithPasswordAndWebAuthnAsync,
    Meteor.passwordlessLoginWithTokenAndWebAuthn,
    Meteor.passwordlessLoginWithTokenAndWebAuthnAsync,
    Accounts.isWebAuthnSupported,
    Accounts.isWebAuthnPlatformAuthenticatorAvailable,
    Accounts.isWebAuthnImmediateUISupported,
    Accounts.registerWebAuthnCredential,
    Accounts.registerWebAuthnCredentialAsync,
    Accounts.listWebAuthnCredentials,
    Accounts.listWebAuthnCredentialsAsync,
    Accounts.renameWebAuthnCredential,
    Accounts.renameWebAuthnCredentialAsync,
    Accounts.removeWebAuthnCredential,
    Accounts.removeWebAuthnCredentialAsync,
    Accounts.createUserWithWebAuthn,
    Accounts.createUserWithWebAuthnAsync,
    Accounts.enableWebAuthnSecondFactor,
    Accounts.enableWebAuthnSecondFactorAsync,
    Accounts.disableWebAuthnSecondFactor,
    Accounts.disableWebAuthnSecondFactorAsync,
    Accounts.hasWebAuthnSecondFactorEnabled,
    Accounts.hasWebAuthnSecondFactorEnabledAsync,
  ].forEach(fn => test.equal(typeof fn, 'function'));
  test.equal(typeof Accounts.isWebAuthnSupported(), 'boolean');
});

Tinytest.addAsync(
  'accounts-webauthn - client - arguments are validated before any ceremony',
  async test => {
    await new Promise(resolve => {
      Accounts.createUserWithWebAuthn({}, error => {
        test.equal(error.error, 400);
        resolve();
      });
    });
    await new Promise(resolve => {
      Accounts.renameWebAuthnCredential('', 'name', error => {
        test.equal(error.error, 400);
        resolve();
      });
    });
    await rejectsWithCode(test, Meteor.loginWithPasswordAndWebAuthnAsync('someone', 42), 400);
    await rejectsWithCode(test, Meteor.passwordlessLoginWithTokenAndWebAuthnAsync('someone', ''), 400);
    await rejectsWithCode(test, Accounts.removeWebAuthnCredentialAsync(''), 400);
    await rejectsWithCode(test, Accounts.registerWebAuthnCredentialAsync({ name: '' }), 400);
  }
);

Tinytest.addAsync(
  'accounts-webauthn - client - ceremonies fail cleanly when WebAuthn is unsupported',
  async test => {
    await withoutWebAuthn(async () => {
      test.isFalse(Accounts.isWebAuthnSupported());
      await rejectsWithCode(test, Meteor.loginWithWebAuthnAsync(), 'webauthn-not-supported');
      await new Promise(resolve => {
        Accounts.registerWebAuthnCredential('Key', error => {
          test.equal(error.error, 'webauthn-not-supported');
          resolve();
        });
      });
    });
  }
);

Tinytest.addAsync(
  'accounts-webauthn - client - authentication options round trip',
  async test => {
    const options = await new Promise((resolve, reject) => {
      Accounts.connection.call(
        'generateWebAuthnAuthenticationOptions',
        { mode: 'login' },
        (error, result) => (error ? reject(error) : resolve(result))
      );
    });
    test.isTrue(typeof options.challenge === 'string' && options.challenge.length > 0);
    test.isTrue(typeof options.rpId === 'string' && options.rpId.length > 0);
    test.equal(options.allowCredentials, []);
  }
);

Tinytest.addAsync(
  'accounts-webauthn - client - management methods require a logged-in user',
  async test => {
    await Meteor.logoutAsync?.().catch(() => {});
    await rejectsWithCode(test, Accounts.listWebAuthnCredentialsAsync(), 'no-logged-user');
    await rejectsWithCode(test, Accounts.hasWebAuthnSecondFactorEnabledAsync(), 'no-logged-user');
    await new Promise(resolve => {
      Accounts.hasWebAuthnSecondFactorEnabled(error => {
        test.equal(error.error, 'no-logged-user');
        resolve();
      });
    });
  }
);

/**
 * Runs `fn` with a browser that supports Immediate UI mode (or not, with
 * `immediateGet: false`) and answers `navigator.credentials.get` with `get`.
 * @param {Object} options
 * @param {Boolean} [options.immediateGet=true]
 * @param {Function} options.get Receives the request options.
 * @param {Function} fn
 * @returns {Promise<void>}
 */
const withImmediateUI = async ({ immediateGet = true, get }, fn) => {
  const pkc = Object.getOwnPropertyDescriptor(window, 'PublicKeyCredential');
  Object.defineProperty(window, 'PublicKeyCredential', {
    value: {
      getClientCapabilities: async () => ({ immediateGet }),
      parseRequestOptionsFromJSON: json => ({ parsed: json }),
    },
    configurable: true,
    writable: true,
  });
  const credentials = Object.getOwnPropertyDescriptor(navigator, 'credentials');
  Object.defineProperty(navigator, 'credentials', {
    value: { get },
    configurable: true,
  });
  try {
    await fn();
  } finally {
    if (credentials) {
      Object.defineProperty(navigator, 'credentials', credentials);
    } else {
      delete navigator.credentials;
    }
    if (pkc) {
      Object.defineProperty(window, 'PublicKeyCredential', pkc);
    } else {
      delete window.PublicKeyCredential;
    }
  }
};

const notAllowed = () =>
  Object.assign(new Error('No credentials'), { name: 'NotAllowedError' });

Tinytest.addAsync(
  'accounts-webauthn - client - immediate UI resolves null without support or credentials',
  async test => {
    let calls = 0;
    await withImmediateUI(
      { immediateGet: false, get: async () => { calls += 1; } },
      async () => {
        test.isFalse(await Accounts.isWebAuthnImmediateUISupported());
        test.isNull(await Meteor.loginWithImmediateUIAsync());
      }
    );
    test.equal(calls, 0);

    await withImmediateUI({ get: async () => { throw notAllowed(); } }, async () => {
      test.isTrue(await Accounts.isWebAuthnImmediateUISupported());
      test.isNull(await Meteor.loginWithImmediateUIAsync());
    });

    await withImmediateUI(
      { get: async () => { throw Object.assign(new Error('x'), { name: 'NotSupportedError' }); } },
      async () => test.isNull(await Meteor.loginWithImmediateUIAsync())
    );

    await withImmediateUI({ get: async () => null }, async () => {
      test.isNull(await Meteor.loginWithImmediateUIAsync());
    });

    await withImmediateUI(
      { get: async () => { throw Object.assign(new Error('x'), { name: 'SecurityError' }); } },
      () => rejectsWithCode(test, Meteor.loginWithImmediateUIAsync(), 'webauthn-invalid-domain')
    );
    await withImmediateUI(
      { get: async () => { throw Object.assign(new Error('x'), { name: 'AbortError' }); } },
      () => rejectsWithCode(test, Meteor.loginWithImmediateUIAsync(), 'webauthn-ceremony-failed')
    );

    const status = Accounts.connection.status;
    Accounts.connection.status = () => ({ connected: false });
    try {
      await withImmediateUI({ get: async () => { calls += 1; } }, async () => {
        test.isNull(await Meteor.loginWithImmediateUIAsync());
      });
    } finally {
      Accounts.connection.status = status;
    }
    test.equal(calls, 0);
  }
);

Tinytest.addAsync(
  'accounts-webauthn - client - immediate UI request offers passwords and no allowCredentials',
  async test => {
    let request;
    await withImmediateUI(
      { get: async options => { request = options; throw notAllowed(); } },
      async () => {
        await Meteor.loginWithImmediateUIAsync();
        test.equal(request.uiMode, 'immediate');
        test.isTrue(request.password);
        test.isTrue(request.publicKey.parsed.challenge.length > 0);
        test.equal(request.publicKey.parsed.allowCredentials, []);

        await Meteor.loginWithImmediateUIAsync({ password: false });
        test.isFalse(request.password);
      }
    );
  }
);

Tinytest.addAsync(
  'accounts-webauthn - client - immediate UI logs in with the chosen password',
  async test => {
    const original = Meteor.loginWithPasswordAsync;
    let args;
    Meteor.loginWithPasswordAsync = async (...rest) => {
      args = rest;
      return { id: 'user' };
    };
    try {
      await withImmediateUI(
        { get: async () => ({ type: 'password', id: 'a@b.c', password: 'secret' }) },
        async () => {
          test.equal(await Meteor.loginWithImmediateUIAsync(), { id: 'user' });
          test.equal(args, ['a@b.c', 'secret']);
        }
      );
    } finally {
      Meteor.loginWithPasswordAsync = original;
    }
  }
);

Tinytest.addAsync(
  'accounts-webauthn - client - immediate UI sends a chosen passkey to the login handler',
  async test => {
    const assertion = {
      id: 'AAAA',
      rawId: 'AAAA',
      type: 'public-key',
      response: {
        clientDataJSON: 'not-json',
        authenticatorData: 'AAAA',
        signature: 'AAAA',
      },
    };
    await withImmediateUI(
      { get: async () => ({ type: 'public-key', toJSON: () => assertion }) },
      // The server parses the assertion, so it reached the WebAuthn login handler.
      () => rejectsWithCode(test, Meteor.loginWithImmediateUIAsync(), 'invalid-webauthn-response')
    );
  }
);

Tinytest.addAsync(
  'accounts-webauthn - client - immediate UI offers passwords only when passwordless login is off',
  async test => {
    const original = Accounts.connection.callAsync;
    Accounts.connection.callAsync = async () => {
      throw new Meteor.Error('webauthn-passwordless-disabled');
    };
    let request;
    try {
      await withImmediateUI(
        { get: async options => { request = options; throw notAllowed(); } },
        async () => {
          test.isNull(await Meteor.loginWithImmediateUIAsync());
          test.isTrue(request.password);
          test.isUndefined(request.publicKey);
          request = undefined;
          test.isNull(await Meteor.loginWithImmediateUIAsync({ password: false }));
          test.isUndefined(request);
        }
      );
    } finally {
      Accounts.connection.callAsync = original;
    }
  }
);

Tinytest.addAsync(
  'accounts-webauthn - client - immediate UI offers passwords alone when no authenticator answers',
  async test => {
    const original = Meteor.loginWithPasswordAsync;
    Meteor.loginWithPasswordAsync = async () => ({ id: 'user' });
    const requests = [];
    try {
      await withImmediateUI(
        {
          get: async options => {
            requests.push(options);
            if (options.publicKey) {
              throw Object.assign(new Error('x'), { name: 'NotSupportedError' });
            }
            return { type: 'password', id: 'a@b.c', password: 'secret' };
          },
        },
        async () => test.equal(await Meteor.loginWithImmediateUIAsync(), { id: 'user' })
      );
    } finally {
      Meteor.loginWithPasswordAsync = original;
    }
    test.equal(requests.length, 2);
    test.isUndefined(requests[1].publicKey);
    test.isTrue(requests[1].password);
  }
);

Tinytest.addAsync(
  'accounts-webauthn - client - immediate UI joins a pending call',
  async test => {
    const requests = [];
    await withImmediateUI(
      { get: async options => { requests.push(options); throw notAllowed(); } },
      async () => {
        const first = Meteor.loginWithImmediateUIAsync();
        test.isTrue(Meteor.loginWithImmediateUIAsync() === first);
        test.isNull(await first);
        test.equal(requests.length, 1);
        // Settled calls are not reused.
        test.isNull(await Meteor.loginWithImmediateUIAsync());
        test.equal(requests.length, 2);
      }
    );
  }
);

Tinytest.addAsync(
  'accounts-webauthn - client - immediate UI needs accounts-password for passwords',
  async test => {
    let request;
    const original = Meteor.loginWithPasswordAsync;
    Meteor.loginWithPasswordAsync = undefined;
    try {
      await withImmediateUI(
        { get: async options => { request = options; throw notAllowed(); } },
        async () => {
          test.isNull(await Meteor.loginWithImmediateUIAsync({ password: true }));
          test.isFalse(request.password);
        }
      );
    } finally {
      Meteor.loginWithPasswordAsync = original;
    }
  }
);

Tinytest.addAsync(
  'accounts-webauthn - client - immediate UI gives up on a challenge that does not arrive',
  async test => {
    const original = Accounts.connection.callAsync;
    Accounts.connection.callAsync = () => new Promise(() => {});
    let calls = 0;
    try {
      await withImmediateUI({ get: async () => { calls += 1; } }, async () => {
        test.isNull(await Meteor.loginWithImmediateUIAsync());
      });
    } finally {
      Accounts.connection.callAsync = original;
    }
    test.equal(calls, 0);
  }
);
