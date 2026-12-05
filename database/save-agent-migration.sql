-- Additive, rerunnable; never changes orders, existing bills or statuses.
INSERT IGNORE INTO roles (name) VALUES ('SAVE_AGENT');
CREATE TABLE IF NOT EXISTS save_agent_bills (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL UNIQUE,
  generated_by INT NOT NULL,
  generated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  template_version INT NOT NULL DEFAULT 1,
  snapshot JSON NOT NULL,
  CONSTRAINT fk_save_bill_order FOREIGN KEY (order_id) REFERENCES orders(id),
  CONSTRAINT fk_save_bill_agent FOREIGN KEY (generated_by) REFERENCES employees(id),
  INDEX idx_save_bill_generated (generated_at)
) ENGINE=InnoDB;
