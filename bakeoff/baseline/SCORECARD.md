# Bake-off scorecard

Every number is measured from the records, apart from cost, which is the catalog price Pi computes (an estimate).

## Batch phase0

30 records. App commit 100e0ce. Engines: manifold.

### manifold: per prompt

| Prompt | Gate | F (gate as 0) | F (passing) | Dim error median / worst (mm) | Missing | E | Wall (min) | Turns | Model calls | Tokens | Cost (est.) | Reruns | Score | Gate failures |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| p01-press-cap | 3/3 | 1.00 | 1.00 | 0.001 / 0.003 | 0 | 0.98 | 0.8 | 1.0 | 6.3 | 155,615 | $0.38 | 0 | n/a | none |
| p02-jar-lid | 3/3 | 1.00 | 1.00 | 0.001 / 0.010 | 0 | 0.77 | 10.2 | 1.0 | 18.0 | 1,163,244 | $1.82 | 0 | n/a | none |
| p03-snap-box | 3/3 | 1.00 | 1.00 | 0.000 / 0.000 | 0 | 0.98 | 1.0 | 1.0 | 6.7 | 217,229 | $0.59 | 0 | n/a | none |
| p04-wall-bracket | 3/3 | 1.00 | 1.00 | 0.000 / 0.018 | 0 | 0.98 | 0.8 | 1.0 | 7.0 | 195,987 | $0.45 | 0 | n/a | none |
| p05-vase | 3/3 | 1.00 | 1.00 | 0.006 / 0.100 | 0 | 0.94 | 2.8 | 1.0 | 9.7 | 484,803 | $1.07 | 0 | n/a | none |
| p06-fox | 3/3 | 1.00 | 1.00 | 0.000 / 0.000 | 0 | 0.94 | 2.6 | 1.0 | 13.0 | 613,887 | $1.18 | 0 | n/a | none |
| p07-cabinet-handle | 3/3 | 1.00 | 1.00 | 0.000 / 0.019 | 0 | 0.97 | 1.5 | 1.0 | 7.0 | 289,182 | $0.80 | 0 | n/a | none |
| p08-phone-stand | 3/3 | 1.00 | 1.00 | 0.000 / 0.008 | 0 | 0.94 | 2.5 | 1.0 | 9.0 | 482,859 | $1.27 | 0 | n/a | none |
| p09-planter | 3/3 | 1.00 | 1.00 | 0.000 / 0.351 | 0 | 0.94 | 2.6 | 1.0 | 10.0 | 463,246 | $1.13 | 0 | n/a | none |
| p10-cable-clip | 3/3 | 1.00 | 1.00 | 0.000 / 0.017 | 0 | 0.89 | 5.1 | 1.0 | 7.7 | 733,918 | $2.57 | 0 | n/a | none |

### manifold: per category

| Category | Gate | F (gate as 0) | Dim error median (mm) | E | Wall (min) | Tokens | Cost (est.) | Score |
|---|---|---|---|---|---|---|---|---|
| fit | 12/12 | 1.00 | 0.000 | 0.93 | 3.2 | 1,732,075 | $3.24 | n/a |
| organic | 9/9 | 1.00 | 0.000 | 0.95 | 2.3 | 1,387,872 | $3.05 | n/a |
| mixed | 9/9 | 1.00 | 0.000 | 0.92 | 3.4 | 1,680,023 | $4.97 | n/a |

Totals: 30/30 passed the gate. 4,799,970 tokens, $11.26 estimated, 89.8 run minutes, 0 infrastructure reruns.

### Verdicts

This batch holds one engine. V and the verdicts come in Phase 2, from a batch that runs both engines on one commit.

