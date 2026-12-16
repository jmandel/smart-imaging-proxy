import { generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
const token = () => randomBytes(28).toString("hex");
const dir = ".local/kc-signed";
if (existsSync(dir + "/test.json"))
  throw Error("A test realm already exists. Reuse its credentials.");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const secret = token(),
  password = token();
const names = [
  "launch/patient",
  "patient/Patient.r",
  "patient/ImagingStudy.rs",
];
const realm: any = {
  realm: "imaging",
  enabled: true,
  sslRequired: "none",
  registrationAllowed: false,
  clientScopes: [...names, "system/ImagingStudy.rs"].map((name) => ({
    name,
    protocol: "openid-connect",
    attributes: { "include.in.token.scope": "true" },
  })),
  clients: [
    {
      clientId: "trial-app",
      publicClient: true,
      standardFlowEnabled: true,
      redirectUris: ["http://localhost/callback"],
      protocol: "openid-connect",
      attributes: { "pkce.code.challenge.method": "S256" },
      optionalClientScopes: names,
      protocolMappers: [
        {
          name: "test-patient",
          protocol: "openid-connect",
          protocolMapper: "oidc-usermodel-property-mapper",
          config: {
            "user.attribute": "username",
            "claim.name": "test_patient",
            "jsonType.label": "String",
            "access.token.claim": "true",
            "introspection.token.claim": "true",
          },
        },
      ],
    },
    {
      clientId: "trial-inspector",
      publicClient: false,
      protocol: "openid-connect",
      secret,
      standardFlowEnabled: false,
      serviceAccountsEnabled: true,
    },
  ],
  users: ["sam-example", "robin-example"].map((username) => ({
    username,
    enabled: true,
    emailVerified: true,
    firstName: "Test",
    lastName: "Example",
    email: username + "@example.org",
    credentials: [{ type: "password", value: password, temporary: false }],
  })),
};
for (const backend of [false, true]) {
  const clientId = backend ? "trial-backend" : "trial-confidential";
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const pub = publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  realm.clients.push({
    ...realm.clients[0],
    clientId,
    publicClient: false,
    standardFlowEnabled: !backend,
    serviceAccountsEnabled: backend,
    clientAuthenticatorType: "client-jwt",
    optionalClientScopes: backend ? ["system/ImagingStudy.rs"] : names,
    redirectUris: backend ? [] : realm.clients[0].redirectUris,
    protocolMappers: backend ? [] : realm.clients[0].protocolMappers,
    attributes: {
      ...realm.clients[0].attributes,
      "jwt.credential.public.key": pub,
      "token.endpoint.auth.signing.alg": "RS384",
    },
  });
  if (backend)
    realm.users.push({
      username: "service-account-" + clientId,
      serviceAccountClientId: clientId,
      enabled: true,
    });
  writeFileSync(
    dir + "/" + clientId + ".json",
    JSON.stringify({
      ...privateKey.export({ format: "jwk" }),
      alg: "RS384",
      kid: clientId,
    }),
    { mode: 0o600 },
  );
}
writeFileSync(dir + "/imaging-realm.json", JSON.stringify(realm), {
  mode: 0o644,
});
writeFileSync(dir + "/test.json", JSON.stringify({ secret, password }), {
  mode: 0o600,
});
