# Quickcli.ps AI bridge

A small program you run on your own computer so that the Quickcli.ps editor (a web page) can use:

- **Amazon Bedrock with your local AWS configuration** (`~/.aws`: profiles, SSO, environment variables): Luma Ray 2 videos, Stability pictures, Claude and Nova as the assistant, and Amazon Polly voices;
- **providers whose API refuses web pages** (Runway, Luma AI, Replicate), with API keys **kept in a file on your computer** instead of in the browser.

Your videos are not uploaded anywhere by the bridge. It only forwards what you ask the editor to send to a provider: a prompt, and the frames or the clip you chose.

## Start it

Node.js 18 or later is needed.

```sh
curl -fsSLO https://quickclips.pierrick35.workers.dev/bridge/quickclips-bridge.zip
unzip -o quickclips-bridge.zip -d quickclips-bridge && cd quickclips-bridge
npm install
node bridge.mjs
```

It prints two links. Keep the bridge running while you use AI.

- **`http://127.0.0.1:8977/app/#bridge=…`: the editor served by the bridge.** It works in every browser, Safari included, with nothing to allow. Projects are kept per address, so the videos you made on the website are not listed there (save them as a project file and open them here if needed).
- **`https://quickclips.pierrick35.workers.dev/app/#bridge=…`: pairs the online editor.** Chrome and Firefox then ask once whether the site may reach devices on your local network: allow it. Safari never allows a website to reach a program on your computer: use the first link.

Options: `--port 8977`, `--profile my-aws-profile`, `--region us-west-2`, `--origin https://another-copy-of-the-editor`, `--new-token` (unpairs every browser).

## Amazon Bedrock

- Credentials come from the usual AWS chain: environment variables, `aws sso login --profile …`, `~/.aws/credentials`, `~/.aws/config`. Choose the profile and region in the editor (AI › Settings) or with `--profile` / `--region`.
- **Videos** (Luma Ray 2, `us-west-2` only): Bedrock writes them to an S3 bucket before the editor copies them. In AI › Settings, **Set up video** creates a private bucket `quickclips-<account>-us-west-2`, which deletes files after 7 days. Luma Ray 2 is billed by Luma through AWS Marketplace: the first call subscribes your account (it needs `aws-marketplace:Subscribe` and a payment method).
- Permissions used: `bedrock:InvokeModel`, `bedrock:GetAsyncInvoke`, `bedrock:ListFoundationModels`, `bedrock:ListInferenceProfiles`, `s3:CreateBucket`, `s3:PutBucketPublicAccessBlock`, `s3:PutLifecycleConfiguration`, `s3:ListBucket`, `s3:GetObject` (and Bedrock's own `s3:PutObject` into that bucket), `polly:SynthesizeSpeech`, `polly:DescribeVoices`, `sts:GetCallerIdentity`.

## Security

- It listens on `127.0.0.1` only.
- It answers only pages of the editor's addresses (or the editor served on this computer), and only requests carrying the pairing token.
- It never fetches addresses on this computer or your local network for a page, and only reads its own S3 bucket.
- Its settings, keys included, are in `~/.quickclips/bridge.json`, readable by you only.

Licence: GNU AGPL v3, like the editor.
