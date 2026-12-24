-- Online payment log — stores Razorpay gateway details for every invoice payment collected
-- via the public /app/flow/pay/{token} page or the webhook recovery path.
-- PaymentUID links back to Transaction.PaymentsTbl for the ERP payment record.

CREATE TABLE IF NOT EXISTS Transaction.OnlinePaymentLogTbl (
    LogUID             INT AUTO_INCREMENT PRIMARY KEY,
    PaymentUID         INT          NOT NULL,
    TransUID           INT          NOT NULL,
    OrgUID             INT          NOT NULL,
    Gateway            VARCHAR(20)  NOT NULL DEFAULT 'Razorpay',
    GatewayOrderId     VARCHAR(80)  NULL,
    GatewayPaymentId   VARCHAR(80)  NULL,
    GatewaySignature   VARCHAR(200) NULL,
    Amount             DECIMAL(13,3) NOT NULL DEFAULT 0,
    Currency           VARCHAR(5)   NOT NULL DEFAULT 'INR',
    CreatedOn          DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,

    INDEX idx_payment  (PaymentUID),
    INDEX idx_trans    (TransUID),
    INDEX idx_org      (OrgUID),
    INDEX idx_gw_pay   (GatewayPaymentId)
);
