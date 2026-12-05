// method_D_mutable: see header. Public Engine / CustomizableObject runtime API only.
#include "MutableLabCatalogLibrary.h"

#include "Engine/Texture2D.h"
#include "Engine/SkeletalMesh.h"
#include "Materials/MaterialInterface.h"
#include "MuCO/CustomizableObject.h"
#include "MuCO/CustomizableObjectInstance.h"
#include "UObject/Package.h"
#include "Misc/PackageName.h"
#include "AssetRegistry/AssetRegistryModule.h"
#include "JsonObjectConverter.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

UCustomizableObjectInstance* UMutableLabCatalogLibrary::CreateInstanceAsset(UCustomizableObject* CO, const FString& PackagePath)
{
	if (!CO || PackagePath.IsEmpty()) return nullptr;
	UPackage* Pkg = CreatePackage(*PackagePath);
	if (!Pkg) return nullptr;
	Pkg->FullyLoad();
	const FString Name = FPackageName::GetShortName(PackagePath);
	UCustomizableObjectInstance* Inst = NewObject<UCustomizableObjectInstance>(Pkg, *Name, RF_Public | RF_Standalone | RF_Transactional);
	Inst->SetObject(CO);
	FAssetRegistryModule::AssetCreated(Inst);
	Pkg->MarkPackageDirty();
	return Inst;
}

UTexture2D* UMutableLabCatalogLibrary::CreateMaskTexture(const FString& PackagePath, int32 Width, int32 Height, const TArray<uint8>& Gray)
{
	if (Width <= 0 || Height <= 0 || Gray.Num() != Width * Height) return nullptr;
	UPackage* Pkg = CreatePackage(*PackagePath);
	if (!Pkg) return nullptr;
	Pkg->FullyLoad();
	const FString Name = FPackageName::GetShortName(PackagePath);
	UTexture2D* T = NewObject<UTexture2D>(Pkg, *Name, RF_Public | RF_Standalone | RF_Transactional);
	T->PreEditChange(nullptr);
	T->Source.Init(Width, Height, 1, 1, TSF_G8, Gray.GetData());
	T->SRGB = false;
	T->CompressionSettings = TC_Masks;
	T->MipGenSettings = TMGS_NoMipmaps;
	T->Filter = TF_Nearest;
	T->NeverStream = true;
	T->PostEditChange();
	FAssetRegistryModule::AssetCreated(T);
	Pkg->MarkPackageDirty();
	return T;
}

FString UMutableLabCatalogLibrary::CatalogToJson(UDataTable* Table)
{
	TSharedRef<FJsonObject> J = MakeShared<FJsonObject>();
	if (Table && Table->GetRowStruct() == FMutableLabPartCatalogRow::StaticStruct())
	{
		for (const TPair<FName, uint8*>& Row : Table->GetRowMap())
		{
			TSharedRef<FJsonObject> R = MakeShared<FJsonObject>();
			FJsonObjectConverter::UStructToJsonObject(FMutableLabPartCatalogRow::StaticStruct(), Row.Value, R, 0, 0);
			J->SetObjectField(Row.Key.ToString(), R);
		}
	}
	FString Out;
	TSharedRef<TJsonWriter<>> W = TJsonWriterFactory<>::Create(&Out);
	FJsonSerializer::Serialize(J, W);
	return Out;
}
