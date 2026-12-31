/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

const {ChatGPT} = ChromeUtils.importESModule("resource:///actors/SkinkServices.sys.mjs");
const issuer = "https://auth.openai.com";
const api = "https://api.openai.com/v1";
const bytes = s => new TextEncoder().encode(s);
const encode = value => ChromeUtils.base64URLEncode(value, {pad:false});
const json = value => encode(bytes(JSON.stringify(value)));
const response = value => new Response(JSON.stringify(value));
const algorithm = {name:"RSASSA-PKCS1-v1_5", hash:"SHA-256"};
const pair = crypto.subtle.generateKey({...algorithm, modulusLength:2048,
  publicExponent:new Uint8Array([1,0,1])}, true, ["sign","verify"]);
// Set fixture.client to the second one to sign in as somebody else.
const clients = ["oaiapp_fixture", "oaiapp_second"];
let auth;
export const fixture = {client:clients[0], mode:"ok", requests:[], senders:[], revoked:false, models:0, exchanges:0};

ChatGPT.open = async url => {
  auth = Object.fromEntries(new URL(url).searchParams);
  const target = new URL(auth.redirect_uri);
  if (!url.startsWith(issuer + "/api/accounts/authorize?") || target.hostname !== "127.0.0.1" ||
      target.pathname !== "/auth/callback" || auth.resource !== api || !auth.ext_agent_host_id ||
      auth.code_challenge_method !== "S256") throw new Error("Unexpected authorization");
  target.search = new URLSearchParams({state:"wrong", client_id:fixture.client, code:"fixture"});
  fixture.invalid = (await fetch(target.href)).status;
  if (fixture.mode === "hold") return;
  target.searchParams.set("state", auth.state);
  if (fixture.mode === "deny") target.searchParams.set("error", "access_denied");
  await fetch(target.href);
};

ChatGPT.fetch = async (url, options) => {
  if (options.redirect !== "error" || options.credentials !== "omit") throw new Error("ambient credentials");
  if (url === issuer + "/.well-known/openid-configuration" && fixture.mode === "limit-discovery" && fixture.exchanges)
    return new Response(null, {status:429});
  if (url === issuer + "/.well-known/openid-configuration") return response({issuer,
    authorization_endpoint:issuer + "/api/accounts/authorize", token_endpoint:issuer + "/token",
    jwks_uri:issuer + "/keys", revocation_endpoint:issuer + "/revoke"});
  if (url === issuer + "/keys") return response({keys:[
    {...await crypto.subtle.exportKey("jwk", (await pair).publicKey), kid:"test"}]});
  if (url === issuer + "/token") {
    fixture.exchanges++;
    const grant = Object.fromEntries(options.body);
    if (!clients.includes(grant.client_id) || grant.resource !== api) throw new Error("Wrong registration");
    // Each account has tokens of its own, so a mix-up can't pass.
    const own = grant.client_id === clients[1] ? "-second" : "";
    if (grant.refresh_token) {
      if (fixture.mode === "limit-renewal") return new Response(null, {status:429});
      if (fixture.mode === "forbid-renewal") return new Response(null, {status:403});
      if (fixture.mode === "refuse-renewal") return new Response(null, {status:400});
      if (grant.refresh_token !== "refresh1" + own) throw new Error("Wrong refresh token");
      return response({token_type:"Bearer", access_token:"access2" + own, refresh_token:"refresh2" + own,
        expires_in:3600, scope:"chatgpt.tokens.use.direct resource.invoke"});
    }
    if (auth.redirect_uri !== grant.redirect_uri || grant.code !== "fixture" ||
        encode(await crypto.subtle.digest("SHA-256", bytes(grant.code_verifier))) !== auth.code_challenge)
      throw new Error("PKCE failed");
    const client = grant.client_id, second = client === clients[1];
    const claims = {iss:issuer, sub:second ? "synthetic2" : "synthetic", email:second ? "second@example.org" : "test@example.org", aud:fixture.mode === "array" ? [client] : fixture.mode === "extra" ? [client, "untrusted"] : client,
      exp:Math.floor(Date.now()/1000)+300, nonce:fixture.mode === "bad" ? "wrong" : auth.nonce};
    const jwt = json({alg:"RS256",kid:"test"}) + "." + json(claims);
    const signature = await crypto.subtle.sign(algorithm, (await pair).privateKey, bytes(jwt));
    if (fixture.mode === "signature") new Uint8Array(signature)[0] ^= 1;
    return response({id_token:jwt+"."+encode(signature), token_type:"Bearer", access_token:"access1" + own,
      refresh_token:"refresh1" + own, expires_in:15, scope:fixture.mode === "identity" ? "openid" : auth.scope});
  }
  if (url === issuer + "/revoke") {
    fixture.revoked = options.body.get("token") === "refresh2";
    return new Response("");
  }
  if (url === api + "/models" && /^Bearer access[12](-second)?$/.test(options.headers.Authorization)) {
    fixture.models++;
    if (fixture.levels) return response({models:[{slug:"fixture", display_name:"GPT Test", visibility:"list",
      supported_reasoning_levels:fixture.levels.map(effort => ({effort}))}]});
    if (fixture.mode === "new-model") return response({models:[{slug:"second", display_name:"GPT Second", visibility:"list"}]});
    return response({models:[{slug:"fixture", display_name:"GPT Test", visibility:"list"},
      {slug:"second", display_name:"GPT Second", visibility:"list"},
      {slug:"hidden", display_name:"Unavailable", visibility:"hide"}]});
  }
  if (url !== api + "/responses" || !/^Bearer access2(-second)?$/.test(options.headers.Authorization))
    throw new Error("Unexpected destination or credential");
  const body = JSON.parse(options.body);
  if (body.store !== false || !body.stream || !["fixture", "second"].includes(body.model)) throw new Error("Invalid request");
  fixture.requests.push(body);
  fixture.senders.push(options.headers.Authorization.endsWith("-second") ? clients[1] : clients[0]);
  if (typeof fixture.mode === "number") return new Response(null, {status:fixture.mode});
  if (fixture.mode === "drop") throw new Error("Connection lost");
  if (fixture.mode === "stream") return new Promise((_, reject) => {
    options.signal.addEventListener("abort", () => {
      fixture.stopped = true;
      reject(new Error("Stopped"));
    }, {once:true});
  });
  if (fixture.openPage && fixture.requests.length === 1) {
    const call = {type:"function_call", call_id:"open", name:"pages__webpane_open",
      arguments:JSON.stringify({url:fixture.openPage})};
    return new Response("data: "+JSON.stringify({type:"response.completed", response:{output:[call]}})+"\n\n");
  }
  // One entry a request: a page to open, or something to say.
  const step = fixture.script?.shift();
  if (step) {
    const output = step.startsWith("http") ? [{type:"function_call", call_id:"call"+fixture.requests.length,
      name:"pages__webpane_open", arguments:JSON.stringify({url:step})}] : [];
    const said = output.length ? [] : [{type:"response.output_text.delta", delta:step}];
    return new Response([...said, {type:"response.completed", response:{output}}]
      .map(event => "data: "+JSON.stringify(event)+"\n\n").join(""));
  }
  const events = [{type:"response.output_text.delta",delta:"An or"},
    {type:"response.output_text.delta",delta:"chid."},{type:"response.completed",response:{output:[]}}];
  return new Response(events.map(event => "data: "+JSON.stringify(event)+"\n\n").join(""));
};
