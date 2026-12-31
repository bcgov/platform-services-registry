# Public Cloud central cost (TCO showback)

Public Cloud has an annual central cost (landing zones, platform team, tooling) that no single project pays directly. The registry shows each project its share as a flat monthly amount based on a T-shirt size, and its total cost of ownership (TCO).

**Showback only. Not an invoice.** Nothing here creates invoices, journal entries or recoveries. Every surface and export carries that label.

Scope: AWS (classic and LZA) and Azure. GCP is not in the registry; Finance enters what GCP recovers as "recovered outside the registry". All amounts are CAD. Amounts in code, tests and this page are illustrative.

## The rule

The rule lives in one pure function module, `app/components/public-cloud/central-cost/central-cost-rules.ts`, used by the server (sizing runs, central view, exports) and the browser (live estimate). Unit tests: `central-cost-rules.test.ts` (test cases T1 to T11, edge cases E1 to E11).

| Term              | Definition                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Last actual       | `MonthlyProductSpendRollup.amountCad` for the last complete calendar month, summed across the licence plate. Missing, negative or classic AWS: 0.      |
| Forecast average  | Average of `CloudCostForecast.monthlyValues` for the 12 months starting with the current calendar month. A missing month is 0; always divided by 12.   |
| Sizing basis      | Existing project: the greater of last actual and forecast average. New request: the forecast average of the submitted forecast.                        |
| Size              | The largest size whose lower bound is less than or equal to the basis. Lower bounds are inclusive, so a basis exactly on a bound gets the higher size. |
| Central cost      | Rate card amount for the provider group (AWS or Azure) and size, per month. Annual = monthly x 12.                                                     |
| TCO (fiscal year) | Forecast spend for the 12 fiscal-year months (April to March) + monthly central cost x 12.                                                             |
| 12-month TCO      | New requests: sum of the first 12 forecast months + monthly central cost x 12.                                                                         |
| Unallocated       | Annual central cost - recovered by registry projects (annualized) - recovered outside the registry. A negative amount is shown as over-recovery.       |

Example (illustrative FY26/27 rate card, bounds M $500, L $2,000, XL $7,500): an Azure project with last actual $1,800 and forecast average $2,400 has basis $2,400, size L, and pays the Azure L rate each month.

## Fiscal year to date against target

The central view compares each project's total cost with its forecast, from April 1 to the last complete month.

-   **Monthly total:** central cost + actual usage for the last complete month. Blank when that month has no actual.
-   **Fiscal year to date:** actual usage + central cost, for complete months the project existed in.
-   **Target:** forecast usage + central cost for the same months.
-   **Months without an actual** are left out of both sides, and the view shows how many months are covered. A missing month never looks like savings.
-   **No status:** projects with no actuals (always the case for classic AWS) or no forecast for those months.
-   Central cost uses the project's current size and rate for every month.

| Colour | Status      | Total cost against target        |
| ------ | ----------- | -------------------------------- |
| Green  | Under       | More than 10% under              |
| Orange | Near target | Within 10% either way, inclusive |
| Red    | Over        | More than 10% over               |

The same comparison is totalled for AWS, Azure and all providers, over the projects that have a status. Exports include all of these figures.

## Data

Both collections are append-only government records (FOIPPA). Every write is a new row with `createdBy` (email) and `createdAt`; `supersedesId` points at the row it replaces. Nothing is updated or deleted.

| Model                               | Current value                                     | Notes                                                                                                                         |
| ----------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `PublicCloudCentralCostRateCard`    | Row nothing supersedes, per `fiscalYearStart`     | Annual central cost, recovered outside the registry, M/L/XL lower bounds, eight rates (2 provider groups x 4 sizes).          |
| `PublicCloudProductCentralCostSize` | Row nothing supersedes, per plate and fiscal year | Size, source (`SIZING_RUN` or `OVERRIDE`), calculated size, inputs used (last actual and its month, forecast average, basis). |

Saving a rate card sends the id of the version the editor started from. If another admin saved a newer version in the meantime, the save is refused with 409 instead of replacing their change. Size overrides work the same way: the request names the size record the admin was looking at.

The current record is the one no other record supersedes, not the one with the latest `createdAt`.

## Sizing lifecycle

1. **Size all projects.** An admin runs sizing for a fiscal year from the central view. Every ACTIVE project gets a new row with the inputs used. A rate card for that fiscal year must exist first.
2. **Re-run.** Admins can re-run for all projects or one project at any time. Each run writes new rows; older rows stay in the history.
3. **Override.** Admins can set a size by hand with a required reason. The calculated size stays visible. A later sizing run keeps the override and only updates the calculated size. Removing an override (also with a reason) returns the project to its calculated size.
4. **Estimated.** A project with no stored size for the current fiscal year shows a live estimate with the same rule, labelled "Estimated, not yet sized". Nothing is written when a request is approved.
5. **Archived** projects (`INACTIVE`) have no central cost and are left out of the central view and its totals. A past fiscal year also leaves out projects that started after it ended.

A rate card change applies immediately to every view; sizes are not recalculated unless an admin re-runs sizing.

## Where it shows

| Surface          | Location                                                                                              | Who                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Project set page | PRODUCT tab, "Central cost (TCO showback)" after "Spend forecast"                                     | Anyone with the product's `viewForecast` permission |
| New project form | Same item after "Spend forecast"; recalculates live from the forecast grid                            | The requester                                       |
| Request review   | Same item on create requests, from the submitted forecast (sizing months start with the request date) | Anyone who can view the request                     |
| Central view     | `/public-cloud/central-cost`, from the user menu and the Finance tabs                                 | `viewPublicCloudCentralCost`                        |

The estimate never blocks submission or approval. Without a rate card for the current fiscal year, project surfaces show "Central cost not available yet".

Everything here is behind the `publicCloudFinance` preview (`session.previews` in `app/core/auth-options.ts`), the same one as Finance reporting and actuals. It is off in production: the sections and menu link are hidden, the central view shows "not enabled" and every central cost API returns 401. Turning the preview on in production turns all of them on together.

## Permissions

| Permission                     | Roles                                                                   | Allows                                                    |
| ------------------------------ | ----------------------------------------------------------------------- | --------------------------------------------------------- |
| `managePublicCloudCentralCost` | `admin`, `public-admin`, `finance-manager`                              | Edit the rate card, see its history, run sizing, override |
| `viewPublicCloudCentralCost`   | the above, plus `billing-reviewer`, `billing-manager`, `billing-reader` | Open the central view and export                          |

## API

| Method and path                                              | Permission                         |
| ------------------------------------------------------------ | ---------------------------------- |
| `GET /api/public-cloud/central-cost?fiscalYear=2026`         | view                               |
| `GET /api/public-cloud/central-cost/rate-cards?fiscalYear=`  | view (history only with manage)    |
| `POST /api/public-cloud/central-cost/rate-cards`             | manage                             |
| `GET /api/public-cloud/central-cost/rate-cards/current`      | any signed-in user (bounds, rates) |
| `POST /api/public-cloud/central-cost/sizing`                 | manage                             |
| `POST /api/public-cloud/central-cost/overrides`              | manage (`size: null` removes)      |
| `GET /api/public-cloud/central-cost/history/{licencePlate}`  | manage                             |
| `GET /api/public-cloud/central-cost/export?format=csv\|xlsx` | view; takes provider, size, source |
| `GET /api/public-cloud/products/{licencePlate}/central-cost` | product `viewForecast`             |

## Differences from the Finance workbook

Finance's workbook sized projects on a 12-month average of actuals. The registry uses the greater of last complete month actual and the 12-month forecast average, which is simpler and tends to give equal or larger sizes. Finance sets the rates in its workbook; the registry stores the adopted rates and does not calculate them.
