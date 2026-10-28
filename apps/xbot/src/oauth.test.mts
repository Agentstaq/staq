import test from "node:test";
import assert from "node:assert/strict";
import { authorizationHeader, percentEncode } from "./oauth.mts";

// The worked example from X's "Creating a signature" documentation.
test("signature matches X's documented example", () => {
  const header = authorizationHeader(
    "POST",
    "https://api.twitter.com/1.1/statuses/update.json?include_entities=true",
    {
      consumerKey: "xvz1evFS4wEEPTGEFPHBog",
      consumerSecret: "kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw",
      token: "370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb",
      tokenSecret: "LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE",
    },
    { status: "Hello Ladies + Gentlemen, a signed OAuth request!" },
    "kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg",
    "1318622958"
  );
  assert.match(header, /oauth_signature="hCtSmYh%2BiHYCEqBWrE7C7hYmtUk%3D"/);
});

test("percentEncode follows RFC 3986", () => {
  assert.equal(percentEncode("Ladies + Gentlemen!*'()"), "Ladies%20%2B%20Gentlemen%21%2A%27%28%29");
  assert.equal(percentEncode("a-b._~"), "a-b._~");
});
