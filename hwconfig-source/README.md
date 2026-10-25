# HW Config Source Code

This directory contains all source code for the HW Config feature of the PCS7 MatrixGenerator application.

## Structure

### Frontend (`frontend/src/`)
- **StepHWConfig.jsx** - Main HW Config step/page component
- **HwImportReview.jsx** - Import review dialog/component
- **HwColumnMappingPanel.jsx** - Column mapping configuration UI
- **HwConfigGrid.tsx** - Hardware configuration grid display
- **StepController.jsx** - Hardware controller management component
- **MRPTopologyView.jsx** - MRP topology visualization
- **StationAutoSlotsEditor.jsx** - Auto slot editor for stations
- **SlotDefaultSubslotsEditor.jsx** - Default subslots editor
- **ImportUIKit.jsx** - Shared UI components and styling
- **api.js** - API client methods for HW Config endpoints

### Backend (`backend/src/`)

#### Routes
- **routes/hwConfig.js** - Main HW Config API endpoints (import, export, generate, etc.)
- **routes/hwControllers.js** - Hardware controller management endpoints
- **routes/hwFieldbuses.js** - Fieldbus configuration endpoints

#### Services
- **services/hwAddressEngine.js** - I/O address calculation and allocation logic
- **services/hwExcelParser.js** - Excel file parsing for hardware imports
- **services/stationUniqueness.js** - Station uniqueness validation

### Database
- **migrations/** - Database schema changes and initialization

### Documentation
- **docs/guide/hw-config.md** - User guide for HW Config feature

## Key Features

1. **Hardware Import** - Upload and import hardware configuration from Excel files
2. **Station Management** - Create, edit, and manage hardware stations
3. **Slot Configuration** - Configure slots, subslots, and modules
4. **Address Allocation** - Automatic I/O address calculation and assignment
5. **Configuration Export** - Export hardware config back to Excel format
6. **CFG Generation** - Generate PCS7 CFG source code from configuration

## Dependencies

- React (frontend)
- Express.js (backend)
- ExcelJS (Excel file handling)
- Postgres/SQLite (database)

## Getting Started

See the main application README for setup instructions.
