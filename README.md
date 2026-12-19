<div align="center">

<img alt="" src="apps/web/public/brand/limpet-animated.gif" width="192">

# limpet.sh

**Lightweight security monitoring for the servers you run.**

Get alerts about vulnerabilities on your servers, ranked by what attackers
are exploiting, not by raw CVSS.

[![CI](https://github.com/pippinmole/limpet.sh/actions/workflows/ci.yml/badge.svg)](https://github.com/pippinmole/limpet.sh/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/pippinmole/limpet.sh?sort=semver)](https://github.com/pippinmole/limpet.sh/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Sign up](https://limpet.sh/) · [Self-host](#-getting-started) · [Documentation](https://docs.limpet.sh/docs/core)

</div>

<p align="center">
  <img alt="Host and container vulnerabilities ranked by CISA KEV and EPSS" src="docs/assets/screenshot.png" width="100%">
</p>

## 💡 Why limpet.sh

Monthly CVE publications nearly quadrupled
from 4,274 in October 2025 to **17,050 in October 2026**.

![Monthly CVE records published from 1999 to 2026, showing a sharp rise in 2026](docs/assets/monthly-cves.webp)

Chart by [Revolution InfoSec via SecurityBrief](https://securitybrief.co.nz/uploads/ckeditor/attachments/4273/unnamed.webp).

**Which of those affect your servers? What should you patch first?**

limpet.sh checks the software you run against published advisories and puts
vulnerabilities attackers are already exploiting at the top of your patch list.
You'll get notified straight away.

## 🚀 Getting started

[Start free on limpet.sh](https://limpet.sh/) or [self-host the platform](https://docs.limpet.sh/docs/core/install-platform)
with one command on a server running Docker Compose.

```sh
curl -fsSL https://raw.githubusercontent.com/pippinmole/limpet.sh/main/install/platform.sh | sudo sh
```

Next, [add your first Debian or Ubuntu server](https://docs.limpet.sh/docs/core/install-agent).
Use the [host install script](https://docs.limpet.sh/docs/core/install-agent#install-with-systemd) **(recommended)** or run it with
[Docker](https://docs.limpet.sh/docs/core/install-agent#run-in-docker) or [Docker Compose](agent/docker-compose.example.yml).

<details>
<summary>Agent permissions and Docker image</summary>

The host installer grants [root-equivalent Docker access](https://docs.limpet.sh/docs/core/agent-security)
if the `docker` group exists. Add `--no-docker` to opt out.

The container image is `ghcr.io/pippinmole/limpet-agent:0.3.1`.

</details>

## 🛠️ Development

[Run limpet.sh locally and explore the codebase](docs/DEVELOPMENT.md).

## 🗺️ Roadmap

[See what's shipped, in progress and planned](docs/ROADMAP.md).

## 🤝 Contributing

Issues and pull requests are welcome. Check the [task tracker](docs/tasks/README.md)
and [design decisions](docs/decisions/README.md) before starting a large change.

## 🔒 Security

[Report vulnerabilities privately through GitHub](https://github.com/pippinmole/limpet.sh/security/advisories/new).

## 📄 License

[MIT](LICENSE) © Jonathan Ruffles

The chatcn-derived files in [`packages/ui`](packages/ui/LICENSE.md) are covered
by the [chatcn License](https://chatcn.dev/docs/license).
