'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    for (const table of ['customer_addresses', 'order_addresses']) {
      const desc = await queryInterface.describeTable(table);
      if (!desc.taluka) {
        await queryInterface.addColumn(table, 'taluka', {
          type: Sequelize.STRING(100),
          allowNull: true,
          after: 'landmark',
        });
      }
      if (!desc.district) {
        await queryInterface.addColumn(table, 'district', {
          type: Sequelize.STRING(100),
          allowNull: true,
          after: 'taluka',
        });
      }
    }
  },

  async down(queryInterface) {
    for (const table of ['customer_addresses', 'order_addresses']) {
      const desc = await queryInterface.describeTable(table);
      if (desc.district) {
        await queryInterface.removeColumn(table, 'district');
      }
      if (desc.taluka) {
        await queryInterface.removeColumn(table, 'taluka');
      }
    }
  },
};
