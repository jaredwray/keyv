# Integration tests

The tests in this folder use the real cloud services: Amazon S3, Cloudflare R2, Azure Blob Storage, and Google Cloud Storage. The default test run does not include them, because they need cloud accounts. They also test what the emulators cannot, for example the conditional delete on Cloud Storage.

The `integration-tests` workflow runs these tests. You start it by hand from the Actions tab, and you select one target or `all`. The object storage targets are `object-storage-s3`, `object-storage-r2`, `object-storage-azure`, and `object-storage-gcs`.

Each run writes its objects under `keyv-integration/<run id>-<random>/`. The tests remove these objects at the end. If a run stops before the end, the lifecycle rule of the bucket removes the objects that stay.

## Secrets

AWS, Azure, and Google Cloud use OpenID Connect (OIDC). GitHub gives the job a short-lived token, and the cloud exchanges it for short-lived credentials. These services need no secret. Their IDs go in environment variables.

Cloudflare R2 has no OIDC sign-in. It needs two secrets: `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`.

## The GitHub environment

The jobs use the shared `integration-tests` environment. See [Integration Tests](../../../../CONTRIBUTING.md#integration-tests) in CONTRIBUTING.md to make it. Set the variables and secrets below in that environment, not in the repository.

Use a bucket or container only for these tests. The Google Cloud role and the R2 token give access to all objects in the bucket.

## Amazon S3

1. Make a bucket, for example `keyv-integration-test`. Keep **Block all public access** on.
2. Add a lifecycle rule to the bucket. Set the prefix to `keyv-integration/` and expire current objects after 1 day.
3. In IAM, add the identity provider `token.actions.githubusercontent.com` with the audience `sts.amazonaws.com`. Do this step only if the account does not have the provider.
4. Make a role with this trust policy. Replace `<account id>`.

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Principal": {
           "Federated": "arn:aws:iam::<account id>:oidc-provider/token.actions.githubusercontent.com"
         },
         "Action": "sts:AssumeRoleWithWebIdentity",
         "Condition": {
           "StringEquals": {
             "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
             "token.actions.githubusercontent.com:sub": "repo:jaredwray/keyv:environment:integration-tests"
           }
         }
       }
     ]
   }
   ```

5. Give the role this inline policy. Replace `<bucket>`.

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": "s3:ListBucket",
         "Resource": "arn:aws:s3:::<bucket>"
       },
       {
         "Effect": "Allow",
         "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
         "Resource": "arn:aws:s3:::<bucket>/keyv-integration/*"
       }
     ]
   }
   ```

   The role needs `s3:ListBucket` on all of the bucket. Without it, S3 gives 403 instead of 404 for a missing object.

6. Set these variables:

   | Variable | Value |
   | --- | --- |
   | `AWS_ROLE_ARN` | The ARN of the role |
   | `AWS_REGION` | The region of the bucket, for example `us-east-1` |
   | `S3_BUCKET` | The name of the bucket |

## Cloudflare R2

1. Make a bucket, for example `keyv-integration-test`.
2. Add an object lifecycle rule to the bucket. Set the prefix to `keyv-integration/` and delete objects after 1 day.
3. Go to **R2 > Manage API tokens** and make an API token with these settings:
   - Permissions: **Object Read & Write**.
   - Specify bucket: only the bucket from step 1.
   - Optional: a TTL. Then you must make a new token when it expires.
4. Set these variables and secrets:

   | Name | Kind | Value |
   | --- | --- | --- |
   | `CLOUDFLARE_ACCOUNT_ID` | Variable | The Cloudflare account ID |
   | `R2_BUCKET` | Variable | The name of the bucket |
   | `R2_ACCESS_KEY_ID` | Secret | The Access Key ID of the token |
   | `R2_SECRET_ACCESS_KEY` | Secret | The Secret Access Key of the token |

The R2 tests do not test the conditional delete, because the R2 documentation does not list `If-Match` for DeleteObject.

## Azure Blob Storage

The job signs in with OIDC. Then it makes a user delegation SAS for the container that expires after 2 hours. The SAS works when the storage account does not allow Shared Key access.

1. Make a storage account and a container, for example `keyv-integration`.
2. Add a lifecycle management rule to the storage account. Set the blob prefix to `<container>/keyv-integration/`, and delete base blobs 1 day after the last change.
3. In Microsoft Entra ID, make an app registration. You can use a user-assigned managed identity instead.
4. Add a federated credential to it with these values:
   - Issuer: `https://token.actions.githubusercontent.com`
   - Subject identifier: `repo:jaredwray/keyv:environment:integration-tests`
   - Audience: `api://AzureADTokenExchange`
5. Give the identity two roles:
   - **Storage Blob Data Contributor** on the container.
   - **Storage Blob Delegator** on the storage account. This role lets the job make the user delegation SAS.

   The identity needs no role on the subscription.

6. Set these variables:

   | Variable | Value |
   | --- | --- |
   | `AZURE_CLIENT_ID` | The client ID of the app registration or managed identity |
   | `AZURE_TENANT_ID` | The ID of the Microsoft Entra tenant |
   | `AZURE_STORAGE_ACCOUNT` | The name of the storage account |
   | `AZURE_STORAGE_CONTAINER` | The name of the container |

## Google Cloud Storage

1. Make a bucket with uniform bucket-level access, for example `keyv-integration-test`.
2. Add a lifecycle rule to the bucket. Set the action to **Delete object**, the age to 1 day, and the object name prefix to `keyv-integration/`.
3. Make a Workload Identity pool and an OIDC provider in it:
   - Issuer: `https://token.actions.githubusercontent.com`
   - Attribute mapping: `google.subject=assertion.sub`, `attribute.repository=assertion.repository`
   - Attribute condition: `assertion.repository == "jaredwray/keyv" && assertion.environment == "integration-tests"`
4. Give the role **Storage Object User** (`roles/storage.objectUser`) on the bucket to this principal. Replace `<project number>` and `<pool>`.

   ```text
   principal://iam.googleapis.com/projects/<project number>/locations/global/workloadIdentityPools/<pool>/subject/repo:jaredwray/keyv:environment:integration-tests
   ```

   You can use a service account instead. Then give the role to the service account, let the principal use the service account, and set `GCP_SERVICE_ACCOUNT`.

5. Set these variables:

   | Variable | Value |
   | --- | --- |
   | `GCP_WORKLOAD_IDENTITY_PROVIDER` | `projects/<project number>/locations/global/workloadIdentityPools/<pool>/providers/<provider>` |
   | `GCS_BUCKET` | The name of the bucket |
   | `GCP_SERVICE_ACCOUNT` | Optional. The email of the service account |

## Run the tests on your computer

Set the variables for the services that you want to test, then run `pnpm test:integration`. A file skips its tests when its variables are not set.

| Service | Variables |
| --- | --- |
| Amazon S3 | `KEYV_INTEGRATION_S3_BUCKET`, plus the usual AWS credentials and `AWS_REGION` |
| Cloudflare R2 | `KEYV_INTEGRATION_R2_ACCOUNT_ID`, `KEYV_INTEGRATION_R2_BUCKET`, `KEYV_INTEGRATION_R2_ACCESS_KEY_ID`, `KEYV_INTEGRATION_R2_SECRET_ACCESS_KEY` |
| Azure Blob Storage | `KEYV_INTEGRATION_AZURE_CONTAINER_URL`: the URL of the container with a SAS |
| Google Cloud Storage | `KEYV_INTEGRATION_GCS_BUCKET`, plus Application Default Credentials |
