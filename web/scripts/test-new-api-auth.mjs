import assert from 'node:assert/strict';
import { constants, createDecipheriv, generateKeyPairSync, privateDecrypt } from 'node:crypto';
import test from 'node:test';
import { NextRequest } from 'next/server.js';

const endpoint = 'https://api.antsk.cn';
const user = { id: 7, username: 'fixture-user', quota: 2500000 };
const password = '防止回归🔑'.repeat(20);
const privateFlow = 'fixture-only-flow';
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const marketKey = publicKey.export({ type: 'spki', format: 'pem' });
const keyID = 'fixture-key';
const authCalls = [];
const replies = [];
let cookie = '';
let blockCookie = false;
let loginMode = 'normal';
let tokenDenied = false;
let temporaryRefreshError = false;
let revokedRefresh = false;
let renewCount = 0;
let revokeCount = 0;
let generation = 0;
let nearExpiry = false;
const oldCache = 'infinite-canvas:new-api-session';
const storage = new Map([[oldCache, '{"user":{"access_token":"fixture-old-cache"}}'], ['project-setting', 'keep-me']]);

function envelope(data, status = 200, code) {
    return Response.json({ success: status === 200 && !code, message: code || '', data, code }, { status });
}

function bundle() {
    generation++;
    const headers = new Headers();
    headers.append('Set-Cookie', 'new_api_refresh=fixture-refresh-' + generation + '; Path=/api/user/auth; HttpOnly');
    headers.append('Set-Cookie', 'new_api_has_session=1; Path=/');
    return Response.json({
        success: true,
        data: {
            access_token: 'fixture-access-' + generation,
            token_type: 'Bearer',
            access_expires_at: Math.floor(Date.now() / 1000) + (nearExpiry && renewCount === 0 ? 15 : 600),
            session: { sid: 'fixture-session' },
            user,
        },
    }, { headers });
}

test('Canvas account client and Next route follow New API rc.52', async (t) => {
    const nativeFetch = globalThis.fetch;
    globalThis.window = { localStorage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: (key) => storage.delete(key),
    } };
    const api = await import('../src/services/new-api-service.ts');
    const route = await import('../src/app/api/new-api/[...path]/route.ts');
    t.after(() => {
        delete globalThis.window;
        globalThis.fetch = nativeFetch;
    });
    function signIn() {
        return api.loginNewApiUser({ username: user.username, password, turnstile: 'test-challenge' }, endpoint);
    }

    globalThis.fetch = async (url, init = {}) => {
        if (url.startsWith('/api/new-api/')) {
            const method = init.method || 'GET';
            const browserHeaders = new Headers(init.headers);
            if (cookie) browserHeaders.set('Cookie', cookie);
            const request = new NextRequest('https://canvas.test' + url, { ...init, headers: browserHeaders });
            const path = request.nextUrl.pathname.slice('/api/new-api/'.length).split('/');
            const response = await route[method](request, { params: Promise.resolve({ path }) });
            const setCookie = response.headers.get('Set-Cookie');
            if (setCookie && !blockCookie) cookie = setCookie.includes('Max-Age=0') ? '' : setCookie.split(';')[0];
            if (method === 'POST' && path[0] === 'session') {
                replies.push({ json: await response.clone().json(), setCookie, cache: response.headers.get('Cache-Control') });
            }
            return response;
        }

        const request = new Request(url, init);
        const target = new URL(url);
        assert.equal(target.origin, endpoint, 'test must not contact a live or third-party endpoint');
        const path = target.pathname;
        authCalls.push(path);
        if (path === '/api/user/login/encryption-key') {
            return envelope({ enabled: true, kid: keyID, public_key: marketKey });
        }
        if (path === '/api/user/login') {
            const body = await request.json();
            assert.equal(target.searchParams.get('turnstile'), 'test-challenge');
            assert.equal(body.password, undefined);
            assert.equal(body.username, user.username);
            assert.equal(body.encryption_key_id, keyID);
            const [version, wrappedKey, nonce, ciphertext] = body.password_encrypted.split('.');
            assert.equal(version, 'v2');
            const key = privateDecrypt({
                key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256', oaepLabel: Buffer.from('password-v2'),
            }, Buffer.from(wrappedKey, 'base64'));
            const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(nonce, 'base64'));
            decipher.setAAD(Buffer.from('password-v2:' + keyID));
            const encrypted = Buffer.from(ciphertext, 'base64');
            decipher.setAuthTag(encrypted.subarray(-16));
            assert.equal(Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()]).toString('utf8'), password);
            if (loginMode === 'normal') return bundle();
            if (loginMode === 'malformed') return envelope({ user });
            return envelope({
                require_verification: true, flow_token: privateFlow,
                methods: [{ method: loginMode === '2fa' ? '2fa' : 'passkey', available: true }],
                expires_at: Math.floor(Date.now() / 1000) + 300,
            });
        }
        if (path === '/api/user/login/verify') {
            const body = await request.json();
            assert.equal(body.flow_token, privateFlow);
            assert.equal(body.method, '2fa');
            if (body.code !== '123456') return envelope(null, 200, body.code === 'expired' ? 'AUTH_FLOW_INVALID' : 'TWOFA_CODE_INVALID');
            return bundle();
        }
        if (path === '/api/user/auth/refresh' || path === '/api/user/auth/logout') {
            assert.equal(request.method, 'POST');
            assert.equal(request.headers.get('Origin'), endpoint);
            assert.equal(request.headers.get('X-Auth-Session'), 'fixture-session');
            assert.equal(request.headers.get('Cookie'), 'new_api_refresh=fixture-refresh-' + generation);
            if (path.endsWith('/logout')) {
                revokeCount++;
                return envelope(null);
            }
            if (revokedRefresh) return envelope(null, 401, 'AUTH_SESSION_REVOKED');
            if (temporaryRefreshError) return envelope(null, 503, 'AUTH_INTERNAL_ERROR');
            renewCount++;
            return bundle();
        }
        assert.equal(request.headers.get('Authorization'), 'Bearer fixture-access-' + generation);
        assert.equal(request.headers.get('Cookie'), null);
        assert.equal(request.headers.get('New-Api-User'), null);
        if (path === '/api/user/self') return envelope(user);
        if (path === '/api/token/') return tokenDenied
            ? envelope(null, 403, 'AUTH_INSUFFICIENT_PRIVILEGE')
            : envelope({ items: [{ id: 99 }], total: 1 });
        assert.fail('Unexpected upstream path: ' + path);
    };

    await t.test('encrypted login, self and token list, opaque Cookie, and no client credential cache', async () => {
        const signedIn = await signIn();
        assert.equal(signedIn.session.userId, user.id);
        assert.equal((await api.getNewApiSelf()).quota, user.quota);
        assert.equal((await api.getNewApiTokens()).total, 1);
        assert.equal((await api.bootstrapNewApiSession(endpoint)).userId, user.id);
        assert.equal(replies.at(-1).cache, 'no-store');
        assert.match(replies.at(-1).setCookie, /^infinite_canvas_new_api_sid=.*HttpOnly.*Secure/);
        assert.doesNotMatch(JSON.stringify(replies), /fixture-access|fixture-refresh|access_token|new_api_refresh/);
        assert.equal(storage.has(oldCache), false);
        assert.equal(storage.get('project-setting'), 'keep-me');
        await api.logoutNewApiUser();
        assert.equal(cookie, '');
    });

    await t.test('cookie not accepted, malformed response, and Passkey-only policy do not create a browser session', async () => {
        blockCookie = true;
        await assert.rejects(signIn(), /无法建立登录会话/);
        blockCookie = false;
        loginMode = 'malformed';
        await assert.rejects(signIn(), /无效的会话/);
        loginMode = 'passkey';
        await assert.rejects(signIn(), /没有可用的 2FA/);
        assert.equal(cookie, '');
        assert.doesNotMatch(JSON.stringify(replies), /fixture-only-flow/);
    });

    await t.test('2FA pending session stays logged out, rejects invalid/expired codes, and rotates Cookie on success', async () => {
        loginMode = '2fa';
        assert.equal((await signIn()).requireTwoFactor, true);
        assert.equal(await api.bootstrapNewApiSession(endpoint), null);
        await assert.rejects(api.verifyNewApiTwoFactor('expired', endpoint), api.NewApiSessionExpiredError);
        assert.equal((await signIn()).requireTwoFactor, true);
        const pendingCookie = cookie;
        await assert.rejects(api.verifyNewApiTwoFactor('111111', endpoint), /TWOFA_CODE_INVALID/);
        assert.equal(cookie, pendingCookie);
        assert.equal((await api.verifyNewApiTwoFactor('123456', endpoint)).session.userId, user.id);
        assert.notEqual(cookie, pendingCookie);
        assert.doesNotMatch(JSON.stringify(replies), /fixture-only-flow|fixture-access|fixture-refresh/);
        await api.logoutNewApiUser();
        loginMode = 'normal';
    });

    await t.test('concurrent renewal, recoverable upstream failure, 403, revoked session and logout', async () => {
        nearExpiry = true;
        temporaryRefreshError = true;
        await assert.rejects(signIn(), /AUTH_INTERNAL_ERROR/);
        assert.ok(cookie);
        temporaryRefreshError = false;
        const [session, tokens] = await Promise.all([api.bootstrapNewApiSession(endpoint), api.getNewApiTokens()]);
        assert.equal(session.userId, user.id);
        assert.equal(tokens.total, 1);
        assert.equal(renewCount, 1);
        tokenDenied = true;
        await assert.rejects(api.getNewApiTokens(), /AUTH_INSUFFICIENT_PRIVILEGE/);
        tokenDenied = false;
        assert.equal((await api.getNewApiTokens()).total, 1);
        const before = revokeCount;
        await api.logoutNewApiUser();
        assert.equal(revokeCount, before + 1);
        assert.equal(await api.bootstrapNewApiSession(endpoint), null);

        renewCount = 0;
        revokedRefresh = true;
        await assert.rejects(signIn(), /无法建立登录会话/);
        assert.equal(await api.bootstrapNewApiSession(endpoint), null);
        const beforeRevokedRequest = authCalls.length;
        await assert.rejects(api.getNewApiTokens(), api.NewApiSessionExpiredError);
        assert.equal(authCalls.length, beforeRevokedRequest, 'revoked local session cannot reach a protected upstream endpoint');
    });
});
