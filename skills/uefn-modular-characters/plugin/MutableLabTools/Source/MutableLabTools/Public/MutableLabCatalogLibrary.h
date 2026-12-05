// method_D_mutable: data + asset helpers for "Mutable as the assembler".
//  * FMutableLabPartCatalogRow  - row struct of the part catalog DataTable (one row = one configurator option). The CO graph is
//                          generated from the table (build_co.py); the CBP exporter resolves the instance's selected
//                          options back to these rows, so the shipped CBP references the ORIGINAL shared part assets.
//  * CreateInstanceAsset  - a saved CustomizableObjectInstance asset (a designer's "look"), which the Mutable editor's
//                          "Create Instance" action would make; Python has no factory for it.
//  * CreateMaskTexture    - an 8-bit grayscale Texture2D asset from raw bytes (UV clip masks for hidden-surface removal),
//                          so masks do not need an Interchange import (one import per commandlet process in UE 5.8).
#pragma once

#include "CoreMinimal.h"
#include "Kismet/BlueprintFunctionLibrary.h"
#include "Engine/DataTable.h"
#include "MutableLabCatalogLibrary.generated.h"

class USkeletalMesh;
class UMaterialInterface;
class UCustomizableObject;
class UCustomizableObjectInstance;
class UTexture2D;

USTRUCT(BlueprintType)
struct FMutableLabPartCatalogRow : public FTableRowBase
{
	GENERATED_BODY()

	/** Configurator slot = Mutable component = CBP component group: BodyType, Head, Top, Bottom, Outer, Accessory, Gloves, Belt, Shoes, Hair. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") FName Slot;
	/** Female | Male (one CustomizableObject per gender). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") FName Gender;
	/** Body type the mesh is fitted to (F1..F4, M1..M6); for BodyType rows the type itself; None = fits any. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") FName BodyType;
	/** Flat (today's faceting) | Weld (smooth normals, faceting from the material). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") FName Flavour;
	/** Head detail level (L0 | L1 | L2) for Head rows. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") FName Lod;
	/** Provenance: the character the part was authored for (Head rows: the identity). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") FName Character;
	/** Designer-facing option label (Mutable enum value). Defaults to the row name. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") FString Label;
	/** The shared part mesh the CBP references. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") TSoftObjectPtr<USkeletalMesh> Mesh;
	/** Further meshes of the same option (multi-piece hair: bun + cap + tie ...), each its own CBP component. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") TArray<TSoftObjectPtr<USkeletalMesh>> ExtraMeshes;
	/** Optional per-section material overrides, in section order over Mesh then ExtraMeshes (empty = the meshes' own slots). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") TArray<TSoftObjectPtr<UMaterialInterface>> Materials;
	/** Zombie variant: per-section override materials in the same order (the zombie CBP = same meshes, these MIs). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") TArray<TSoftObjectPtr<UMaterialInterface>> ZombieMaterials;
	/** Head rows: the skin MI the shared body-type mesh takes for this identity (and its zombie twin). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") TSoftObjectPtr<UMaterialInterface> SkinMaterial;
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") TSoftObjectPtr<UMaterialInterface> ZombieSkinMaterial;
	/** Runtime asset per mesh (Mesh then ExtraMeshes): the follower ChaosClothAsset the exporter built; filled by export. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") TArray<TSoftObjectPtr<UObject>> RuntimeAssets;
	/** Today's stock CBP simulates this part (a kinematic follower here; sim data would need its own CA). */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") bool bSimulatedToday = false;
	/** Free text: stock source asset, notes. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "MutableLab") FString Source;
};

UCLASS()
class UMutableLabCatalogLibrary : public UBlueprintFunctionLibrary
{
	GENERATED_BODY()

public:
	/** New CustomizableObjectInstance asset in its own package (e.g. /Game/Example/Looks/COI_Example), bound to CO. Save it
	 *  with EditorAssetLibrary.save_loaded_asset after setting parameters. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|Catalog")
	static UCustomizableObjectInstance* CreateInstanceAsset(UCustomizableObject* CustomizableObject, const FString& PackagePath);

	/** New 8-bit grayscale Texture2D asset (no sRGB, no mips, nearest filter, Masks compression) from Width*Height bytes. */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|Catalog")
	static UTexture2D* CreateMaskTexture(const FString& PackagePath, int32 Width, int32 Height, const TArray<uint8>& Gray);

	/** Row names + rows of a FMutableLabPartCatalogRow DataTable as JSON (Python cannot read custom-struct rows generically). */
	UFUNCTION(BlueprintCallable, Category = "MutableLab|Catalog")
	static FString CatalogToJson(UDataTable* Table);
};
