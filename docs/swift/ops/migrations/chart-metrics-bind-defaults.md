---
schema: 1
title: "Cluster metrics bind addresses in Fred charts"
impact: minor
configuration: production
configuration_reason: "The chart changes the default exporter bind address. Existing values can override the address."
---

## Applicability

Fred Helm deployments upgrading to this release.

## Prerequisites

The collector needs network access to the pods it scrapes.

## Configuration

The main chart defaults the configured Prometheus exporters to `0.0.0.0`.
Existing explicit addresses take precedence. The standalone agent-pod and
knowledge-base charts use that address when scraping is enabled and no
address is specified.

## Upgrade

Deploy with the usual Helm or Helmfile workflow. The new defaults can
roll existing Deployments on upgrade.

## Validation

Check that the configured scrape targets report `up = 1`.

## Rollback

Use the normal chart rollback procedure. No data migration is involved.

## Limitations

The Control Plane worker and agent preparation worker need an exporter
startup hook before their metrics can be scraped.
