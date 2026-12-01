'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.createTable('email_otp_verifications', {
      id: { type: Sequelize.BIGINT.UNSIGNED, autoIncrement: true, primaryKey: true },
      email: { type: Sequelize.STRING(180), allowNull: false },
      purpose: {
        type: Sequelize.ENUM('register', 'login', 'reset_password'),
        allowNull: false,
        defaultValue: 'register',
      },
      otp_hash: { type: Sequelize.STRING(128), allowNull: false },
      attempts: { type: Sequelize.INTEGER.UNSIGNED, allowNull: false, defaultValue: 0 },
      max_attempts: { type: Sequelize.INTEGER.UNSIGNED, allowNull: false, defaultValue: 5 },
      expires_at: { type: Sequelize.DATE, allowNull: false },
      verified_at: { type: Sequelize.DATE, allowNull: true },
      consumed_at: { type: Sequelize.DATE, allowNull: true },
      ip_address: { type: Sequelize.STRING(64), allowNull: true },
      user_agent: { type: Sequelize.STRING(255), allowNull: true },
      created_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
      },
      updated_at: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.literal('CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP'),
      },
    });

    await queryInterface.addIndex('email_otp_verifications', ['email', 'purpose', 'consumed_at'], {
      name: 'idx_email_otp_lookup',
    });
  },

  async down(queryInterface) {
    await queryInterface.dropTable('email_otp_verifications');
  },
};
