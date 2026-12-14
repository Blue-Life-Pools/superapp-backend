CREATE TABLE "PrivateUpdateReview" (
    "key" TEXT NOT NULL,
    "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrivateUpdateReview_pkey" PRIMARY KEY ("key")
);
